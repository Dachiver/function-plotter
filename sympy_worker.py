# -*- coding: utf-8 -*-
"""SymPy 符号分析服务:从 stdin 逐行读取 JSON 请求,向 stdout 逐行写 JSON 响应。

请求: {"id": 1, "action": "analyze2d"|"analyze3d", "expr": "sin(x)",
       "params": {"a": 2}, "xRange": [-6.28, 6.28], "yRange": [-5, 5]}
响应: {"id": 1, "ok": true, "data": {...}}  或  {"id": 1, "ok": false, "error": "..."}
"""
import sys
import json
import re
import traceback
import concurrent.futures

import sympy
from sympy import symbols, Rational, Interval, oo, diff, limit, simplify
from sympy import solveset, S, FiniteSet, ConditionSet
from sympy.functions.special.beta_functions import betainc_regularized
from sympy.parsing.sympy_parser import (
    parse_expr,
    standard_transformations,
    convert_xor,
    implicit_multiplication_application,
)
from sympy.calculus.util import singularities, continuous_domain, function_range
from sympy.integrals.manualintegrate import integral_steps, manualintegrate

sys.stdin.reconfigure(encoding="utf-8")
sys.stdout.reconfigure(encoding="utf-8")

# Python 3.11+ 限制 int↔str 转换位数(默认 4300),大整数结果的 sstr/latex 会直接抛错;
# 放宽到 10 万位(渲染代价可忽略),输出体积另由 _STR_CAP 截断兜底
if hasattr(sys, "set_int_max_str_digits"):
    sys.set_int_max_str_digits(100000)

TRANSFORMS = standard_transformations + (
    convert_xor,
    implicit_multiplication_application,
)

x, y = symbols("x y")
z = symbols("z")  # 仅 3D 隐式曲面使用(经 extra 注入,不进 RESERVED,避免 2D 解析接受 z)

RESERVED = {"x": x, "y": y}

# ---------- 协议护栏:输入/输出尺寸上限 ----------
_MAX_LINE = 64 * 1024  # 请求行长度上限(字符):正常请求为若干表达式加参数,通常数千字符内,64K 已非常宽松
_EXPR_LEN_CAP = 4000   # 单个表达式字符串长度上限:手工输入的公式通常数百字符,超限多为炸弹或误粘贴
_STR_CAP = 20000       # 输出字符串(sstr/latex 等)长度上限:超限截断,防止巨型结果在 stdio/IPC/KaTeX 各环节被放大
_FMT_OPS_CAP = 3000    # fmt 渲染预算(操作数):sstr/latex 的输出长度与耗时随操作数增长,3000 操作数的输出约 2 万字符


def to_exact(v):
    """把 JSON 数值尽量转成精确有理数,避免浮点污染符号结果。"""
    try:
        return Rational(str(v))
    except Exception:
        return sympy.Float(v)


def to_exact_arg(v, params):
    """边界参数:字符串按符号表达式解析(支持 pi/sqrt(2)/e 等),数值走 to_exact。"""
    if isinstance(v, str):
        try:
            return parse_expression(v, params)
        except Exception:
            return to_exact(float(v))
    return to_exact(v)


def _pw(*args):
    """分段函数 pw(条件1, 值1, 条件2, 值2, …, 默认值) → sympy Piecewise。
    参数按 (条件, 值) 成对;奇数个参数时最后一个为默认值。"""
    pairs = []
    i = 0
    while i + 1 < len(args):
        pairs.append((args[i + 1], args[i]))
        i += 2
    if len(args) % 2 == 1:
        pairs.append((args[-1], True))
    else:
        pairs.append((sympy.nan, True))  # 无默认值:其余情况无定义
    return sympy.Piecewise(*pairs)


def _user_func(name, body, arg_syms):
    """把用户函数体封装成可调用对象:解析 f(x) 时展开为代入实参后的符号表达式。"""
    def fn(*vals):
        if len(vals) != len(arg_syms):
            raise ValueError("函数 %s 需要 %d 个参数,收到 %d 个" % (name, len(arg_syms), len(vals)))
        return body.subs(dict(zip(arg_syms, vals)), simultaneous=True)
    return fn


# ---------- 概率分布函数(与 js/distributions.js 同名同义;此处展开为符号表达式) ----------

def _require_positive(fname, v, label):
    """数值参数必须为正(符号参数无法判定时跳过,交给后续计算)。"""
    if v.is_Number and v.is_real and not bool(v > 0):
        raise ValueError("%s 的参数 %s 必须为正数" % (fname, label))


def _normalpdf(xx, mu=sympy.Integer(0), sigma=sympy.Integer(1)):
    _require_positive("normalpdf", sigma, "sigma")
    return sympy.exp(-(xx - mu) ** 2 / (2 * sigma ** 2)) / (sigma * sympy.sqrt(2 * sympy.pi))


def _normalcdf(xx, mu=sympy.Integer(0), sigma=sympy.Integer(1)):
    _require_positive("normalcdf", sigma, "sigma")
    return (1 + sympy.erf((xx - mu) / (sigma * sympy.sqrt(2)))) / 2


def _binompdf(n, p, k):
    if p.is_Number and not bool(0 <= p <= 1):
        raise ValueError("binompdf 的参数 p 必须在 [0, 1] 内")
    return sympy.binomial(n, k) * p ** k * (1 - p) ** (n - k)


def _poissonpdf(lam, k):
    if lam.is_Number and not bool(lam >= 0):
        raise ValueError("poissonpdf 的参数 lambda 必须非负")
    return lam ** k * sympy.exp(-lam) / sympy.factorial(k)


def _tpdf(xx, nu):
    _require_positive("tpdf", nu, "nu")
    return (sympy.gamma((nu + 1) / 2) / (sympy.sqrt(nu * sympy.pi) * sympy.gamma(nu / 2))
            * (1 + xx ** 2 / nu) ** (-(nu + 1) / 2))


def _tcdf(xx, nu):
    """t 分布 cdf:经正则化不完全 β(betainc_regularized)按符号分段。
    sympy 对 betainc 的积分/化简支持有限,相关符号运算可能保持未求值形式。"""
    _require_positive("tcdf", nu, "nu")
    ib = betainc_regularized(nu / 2, sympy.Rational(1, 2), 0, nu / (nu + xx ** 2))
    return sympy.Piecewise((ib / 2, xx < 0), (1 - ib / 2, True))


def _chisqpdf(xx, k):
    _require_positive("chisqpdf", k, "k")
    return sympy.Piecewise(
        (xx ** (k / 2 - 1) * sympy.exp(-xx / 2) / (2 ** (k / 2) * sympy.gamma(k / 2)), xx >= 0),
        (sympy.Integer(0), True))


def _betainc(xx, a, b):
    """正则化不完全贝塔 I_x(a,b)(参数顺序与 JS 一致:x 在前);
    sympy 的 betainc_regularized 是广义四参形式,I_x(a,b) = I_(0,x)(a,b)。"""
    return betainc_regularized(a, b, 0, xx)


def _gammainc(xx, a):
    """正则化下不完全伽马 P(a,x) = γ(a,x)/Γ(a)(参数顺序与 JS 一致:x 在前)。"""
    _require_positive("gammainc", a, "a")
    return sympy.lowergamma(a, xx) / sympy.gamma(a)


_DIST_LOCALS = {
    "erf": sympy.erf,
    "gammaln": sympy.loggamma,
    "betainc": _betainc,
    "gammainc": _gammainc,
    "normalpdf": _normalpdf,
    "normalcdf": _normalcdf,
    "binompdf": _binompdf,
    "poissonpdf": _poissonpdf,
    "tpdf": _tpdf,
    "tcdf": _tcdf,
    "chisqpdf": _chisqpdf,
}


def build_locals(params, definitions=None, extra=None):
    """构造解析用局部字典:保留符号、数值参数、命名函数(按序解析,体中可引用前面已解析的函数)与额外变量(如 t、th)。"""
    local = dict(RESERVED)
    local["e"] = sympy.E  # 与 mathjs 一致:e 为欧拉数(否则会被当作符号)
    local["pw"] = _pw
    local.update(_DIST_LOCALS)  # 概率分布函数(erf/normalpdf/…,与 JS 端同名)
    for name, val in (params or {}).items():
        local[name] = to_exact(val)
    for name, defn in (definitions or {}).items():
        body_str = defn.get("body", "")
        if len(body_str) > _EXPR_LEN_CAP:
            raise ValueError("命名函数 %s 的定义过长(超过 %d 字符)" % (name, _EXPR_LEN_CAP))
        arg_syms = [sympy.Symbol(a) for a in defn.get("args", [])]
        fn_local = dict(local)
        fn_local.update(zip(defn.get("args", []), arg_syms))
        try:
            _check_known_funcs(body_str, fn_local)
            body = parse_expr(body_str, local_dict=fn_local,
                              transformations=TRANSFORMS)
        except Exception as e:
            raise ValueError("命名函数 %s 的定义无法解析(或存在循环引用):%s" % (name, e))
        local[name] = _user_func(name, body, arg_syms)
    local.update(extra or {})
    return local


# 函数名后紧跟 "(" 的调用模式;未知名按乘法静默解析(mathjs 端已拦,此处兜底报中文错)
_FUNC_CALL = re.compile(r"([A-Za-z_][A-Za-z0-9_]*)\s*\(")
_SYMPY_NAMES = frozenset(vars(sympy))


def _check_known_funcs(expr_str, local):
    """拒绝形如 name(...) 的未知函数调用(否则会被隐式乘法静默解析为 name*x)。"""
    for m in _FUNC_CALL.finditer(expr_str):
        name = m.group(1)
        if name not in local and name not in _SYMPY_NAMES:
            raise ValueError("未识别的函数:%s" % name)


def parse_expression(expr_str, params, definitions=None, extra=None):
    if isinstance(expr_str, str) and len(expr_str) > _EXPR_LEN_CAP:
        raise ValueError("表达式过长(超过 %d 字符)" % _EXPR_LEN_CAP)
    local = build_locals(params, definitions, extra)
    _check_known_funcs(expr_str, local)
    try:
        return parse_expr(expr_str, local_dict=local, transformations=TRANSFORMS)
    except NameError as e:
        raise ValueError("表达式含未识别的函数或符号:%s" % e)
    except Exception as e:
        raise ValueError("表达式无法解析:%s" % e)


def _cap_str(s):
    """字符串长度上限:超限截断并附说明,防止巨型结果撑爆 stdio/IPC/KaTeX。"""
    if len(s) > _STR_CAP:
        return s[:_STR_CAP] + " …(结果过大已截断)"
    return s


def fmt(expr):
    """同时给出纯文本、LaTeX 与数值近似。
    操作数超预算的巨型表达式不渲染具体形式(sstr/latex 生成慢且输出巨大),直接给占位文本。"""
    if safe(lambda: sympy.count_ops(expr) > _FMT_OPS_CAP, False):
        return {"text": "(表达式过大,已省略)", "latex": "(表达式过大,已省略)"}
    out = {"text": safe(lambda: _cap_str(sympy.sstr(expr)), "(结果无法显示)"),
           "latex": safe(lambda: _cap_str(sympy.latex(expr)), "(结果无法显示)")}
    try:
        v = complex(expr.evalf())
        # 仅输出有限实数近似;inf/nan 不是合法 JSON,会让前端整条响应解析失败
        if abs(v.imag) < 1e-12 and abs(v.real) != float("inf") and v.real == v.real:
            out["approx"] = round(v.real, 10)
    except Exception:
        pass
    return out


def fmt_point(px, py):
    return {"x": fmt(px), "y": fmt(py)}


def safe(fn, fallback):
    """单项计算失败时返回 fallback,不拖垮整个分析。"""
    try:
        return fn()
    except Exception:
        return fallback


def as_finite_list(sol):
    """解集转有限列表;空集返回 [],无法枚举返回 None。"""
    if sol is S.EmptySet:
        return []
    if isinstance(sol, (FiniteSet,)):
        return list(sol)
    return None


# 符号积分可能久算不出(如含 Abs 需解超越方程),统一加超时,超时后走数值兜底。
# max_workers=8:超时杀不掉卡死的 sympy 线程,会永久占住一个 worker;池太小(如 2)被占满后,
# 后续提交全部排队等于持续超时,故调大池子延缓耗尽(主进程超时后会 kill 整个 worker 兜底)
_EXEC = concurrent.futures.ThreadPoolExecutor(max_workers=8)


def _with_timeout(fn, seconds):
    fut = _EXEC.submit(fn)
    try:
        return fut.result(timeout=seconds)
    except Exception:
        return None


def _timed(fn, fallback, seconds=5):
    """safe 的限时版:fn 在 seconds 秒内未完成(或抛错)时返回 fallback。
    用于逐项分析(如 analyze2d):单个 sympy 调用卡死只牺牲该项,不拖垮整个分析。"""
    r = _with_timeout(fn, seconds)
    return fallback if r is None else r


def finite_in_domain(result, domain):
    """尽力把解集约束到区间内并转成有限列表;失败返回 None。"""
    try:
        if isinstance(result, ConditionSet):
            return None
        rs = result.intersect(domain)
        return as_finite_list(rs)
    except Exception:
        return None


def analyze2d(req):
    f = parse_expression(req["expr"], req.get("params"), req.get("definitions"))
    xr = req.get("xRange") or [-10, 10]
    domain = Interval(to_exact(xr[0]), to_exact(xr[1]))
    data = {"domainText": sympy.sstr(domain)}

    # 自然定义域与值域(全体实数上;失败时为 None)
    def _natdomain():
        d = continuous_domain(f, x, S.Reals)
        return {"text": sympy.sstr(d), "latex": sympy.latex(d)}
    data["naturalDomain"] = _timed(_natdomain, None)

    def _frange():
        r = function_range(f, x, S.Reals)
        return {"text": sympy.sstr(r), "latex": sympy.latex(r)}
    data["range"] = _timed(_frange, None)

    f1 = safe(lambda: diff(f, x), None)
    f2 = safe(lambda: diff(f, x, 2), None)
    data["derivative1"] = fmt(f1) if f1 is not None else {"error": True}
    data["derivative2"] = fmt(f2) if f2 is not None else {"error": True}

    # 零点(直接在区间内求解,周期函数可枚举出有限个解)
    def _zeros():
        sol = as_finite_list(solveset(f, x, domain=domain))
        if sol is None:
            return {"error": True}
        return [fmt(s) for s in sol]
    data["zeros"] = _timed(_zeros, {"error": True})

    # y 轴截距
    def _yint():
        if 0 in continuous_domain(f, x, S.Reals):
            return fmt(f.subs(x, 0))
        return None
    data["yIntercept"] = _timed(_yint, None)

    # 极值点
    def _extrema():
        if f1 is None:
            return {"error": True}
        crit = as_finite_list(solveset(f1, x, domain=domain))
        if crit is None:
            return {"error": True}
        pts = []
        for c in crit:
            kind = "未知"
            if f2 is not None:
                try:
                    v2 = f2.subs(x, c)
                    if v2.is_Number:
                        if v2 > 0:
                            kind = "极小值"
                        elif v2 < 0:
                            kind = "极大值"
                except Exception:
                    pass
            p = fmt_point(c, f.subs(x, c))
            p["kind"] = kind
            pts.append(p)
        return pts
    data["extrema"] = _timed(_extrema, {"error": True})

    # 拐点
    def _inflect():
        if f2 is None:
            return {"error": True}
        sol = as_finite_list(solveset(f2, x, domain=domain))
        if sol is None:
            return {"error": True}
        return [fmt_point(s, f.subs(x, s)) for s in sol]
    data["inflections"] = _timed(_inflect, {"error": True})

    # 垂直渐近线
    def _vasym():
        cand = finite_in_domain(singularities(f, x), domain)
        if cand is None:
            return {"error": True}
        res = []
        for c in cand:
            try:
                lp = limit(f, x, c, dir="+")
                lm = limit(f, x, c, dir="-")
                if lp in (oo, -oo) or lm in (oo, -oo):
                    res.append(fmt(c))
            except Exception:
                pass
        return res
    data["verticalAsymptotes"] = _timed(_vasym, {"error": True})

    # 水平渐近线(只接受有限的数,排除 oo 与 AccumBounds 振荡情形)
    def _hasym():
        res = []
        for label, pt in (("+oo", oo), ("-oo", -oo)):
            try:
                lv = limit(f, x, pt)
                if lv.is_Number and lv.is_finite:
                    e = fmt(lv)
                    e["dir"] = label
                    res.append(e)
            except Exception:
                pass
        return res
    data["horizontalAsymptotes"] = _timed(_hasym, [])

    # 斜渐近线(仅在无水平渐近线时尝试)
    def _oasym():
        res = []
        for label, pt in (("+oo", oo), ("-oo", -oo)):
            try:
                lv = limit(f, x, pt)
                if lv.is_Number and lv.is_finite:
                    continue
                m = limit(f / x, x, pt)
                if not (m.is_Number and m.is_finite and m != 0):
                    continue
                b = limit(f - m * x, x, pt)
                if not (b.is_Number and b.is_finite):
                    continue
                res.append({"dir": label, "slope": fmt(m), "intercept": fmt(b)})
            except Exception:
                pass
        return res
    data["obliqueAsymptotes"] = _timed(_oasym, [])

    # 奇偶性
    def _parity():
        fm = f.subs(x, -x)
        if simplify(fm - f) == 0:
            return "偶函数"
        if simplify(fm + f) == 0:
            return "奇函数"
        return "非奇非偶"
    data["parity"] = _timed(_parity, "无法判定")

    return data


def analyze3d(req):
    f = parse_expression(req["expr"], req.get("params"), req.get("definitions"))
    data = {}

    fx = safe(lambda: diff(f, x), None)
    fy = safe(lambda: diff(f, y), None)
    data["partialX"] = fmt(fx) if fx is not None else {"error": True}
    data["partialY"] = fmt(fy) if fy is not None else {"error": True}

    def _stationary():
        if fx is None or fy is None:
            return {"error": True}
        xr = req.get("xRange") or [-10, 10]
        yr = req.get("yRange") or [-10, 10]
        dom = (to_exact(xr[0]), to_exact(xr[1]), to_exact(yr[0]), to_exact(yr[1]))
        sols = _with_timeout(lambda: sympy.solve([fx, fy], [x, y], dict=True), 8)
        if sols is None:
            return {"error": True}  # 求解超时或失败
        pts = []
        fxx = diff(f, x, 2)
        fyy = diff(f, y, 2)
        fxy = diff(f, x, y)
        for s in sols:
            sx = s.get(x)
            sy = s.get(y)
            if not (sx.is_Number and sy.is_Number):
                continue
            if not (dom[0] <= sx <= dom[1] and dom[2] <= sy <= dom[3]):
                continue
            kind = "未知"
            try:
                d = (fxx * fyy - fxy ** 2).subs({x: sx, y: sy})
                a = fxx.subs({x: sx, y: sy})
                if d.is_Number and a.is_Number:
                    if d > 0 and a > 0:
                        kind = "极小值"
                    elif d > 0 and a < 0:
                        kind = "极大值"
                    elif d < 0:
                        kind = "鞍点"
            except Exception:
                pass
            pts.append({
                "x": fmt(sx), "y": fmt(sy),
                "z": fmt(f.subs({x: sx, y: sy})), "kind": kind,
            })
        return pts
    data["stationary"] = safe(_stationary, {"error": True})

    return data


def _solve_points_symbolic(eqs, dom):
    """符号求解方程组(关于 x, y),返回视窗 dom 内的实数点;失败或超时返回 None。"""
    sols = _with_timeout(lambda: sympy.solve(eqs, [x, y], dict=True), 8)
    if sols is None:
        return None
    pts = []
    for s in sols:
        sx, sy = s.get(x), s.get(y)
        if sx is None or sy is None:
            continue
        if _real_in_box(sx, sy, dom):
            pts.append(fmt_point(sx, sy))
    return pts


def _curve_points(eqs, dom, box):
    """曲线上的特殊点:先符号求解,失败时数值网格兜底(与交点求解同法)。"""
    exact = safe(lambda: _solve_points_symbolic(eqs, dom), None)
    if exact is not None:
        return {"points": exact, "numeric": False}
    pts = safe(lambda: _nsolve_grid(eqs, box), [])
    return {"points": [fmt_point(sympy.Float(px), sympy.Float(py)) for px, py in (pts or [])],
            "numeric": True}


def analyze_implicit(req):
    """隐式曲线 F(x,y)=0 分析:偏导、隐式求导、水平/竖直切点与奇点(限视窗内)。"""
    params = req.get("params")
    defs = req.get("definitions")
    F = curve_F({"kind": "implicit", "expr": req["expr"]}, params, defs)
    xr = req.get("xRange") or [-10, 10]
    yr = req.get("yRange") or [-10, 10]
    dom = (to_exact(xr[0]), to_exact(xr[1]), to_exact(yr[0]), to_exact(yr[1]))
    box = (float(xr[0]), float(xr[1]), float(yr[0]), float(yr[1]))
    data = {"boxText": "[%s, %s] × [%s, %s]" % tuple(sympy.sstr(v) for v in dom)}

    Fx = safe(lambda: diff(F, x), None)
    Fy = safe(lambda: diff(F, y), None)
    data["partialX"] = fmt(Fx) if Fx is not None else {"error": True}
    data["partialY"] = fmt(Fy) if Fy is not None else {"error": True}

    # 隐式求导:dy/dx = -Fx/Fy;d²y/dx² = -(Fxx·Fy² - 2·Fxy·Fx·Fy + Fyy·Fx²)/Fy³
    d1 = safe(lambda: sympy.simplify(-Fx / Fy), None)
    data["dydx"] = fmt(d1) if d1 is not None else {"error": True}

    def _d2():
        Fxx = diff(F, x, 2)
        Fxy = diff(F, x, y)
        Fyy = diff(F, y, 2)
        return sympy.simplify(-(Fxx * Fy ** 2 - 2 * Fxy * Fx * Fy + Fyy * Fx ** 2) / Fy ** 3)
    d2 = safe(_d2, None)
    data["d2ydx2"] = fmt(d2) if d2 is not None else {"error": True}

    # 水平切点(Fx=0 于曲线上)、竖直切点(Fy=0)、奇点(Fx=Fy=0),均限视窗内
    data["horizontalTangents"] = _curve_points([F, Fx], dom, box) if Fx is not None else {"error": True}
    data["verticalTangents"] = _curve_points([F, Fy], dom, box) if Fy is not None else {"error": True}
    if Fx is not None and Fy is not None:
        data["singular"] = _curve_points([F, Fx, Fy], dom, box)
    else:
        data["singular"] = {"error": True}

    return data


def _classify_jacobian(J):
    """按线性化特征值分类 2D 自治系统平衡点(J 为 2x2 矩阵,元素可数值化)。"""
    t = float(sympy.N(J.trace()))
    d = float(sympy.N(J.det()))
    disc = t * t - 4 * d
    eps = 1e-9 * max(1.0, abs(t), abs(d))
    if abs(d) < eps:
        return "退化(零特征值,无法分类)"
    if d < 0:
        return "鞍点"
    if disc < -eps:
        if t < -eps:
            return "稳定螺旋"
        if t > eps:
            return "不稳定螺旋"
        return "中心(线性化为中心,非线性需进一步判断)"
    return "稳定结点" if t < 0 else "不稳定结点"


def _eigen_list(J):
    """2x2 矩阵的特征值列表(尽量精确,含重数),按数值排序;失败返回 None。"""
    ev = safe(lambda: J.eigenvals(), None)
    if not ev:
        return None
    lst = []
    for e, m in ev.items():
        lst.extend([e] * m)

    def _key(e):
        c = complex(sympy.N(e))
        return (round(c.real, 12), round(c.imag, 12))
    lst.sort(key=_key)
    return lst


def analyze_system(req):
    """2D 自治系统 ẋ=P(x,y), ẏ=Q(x,y) 相图分析:视窗内平衡点(P=Q=0)、
    各点 Jacobian、特征值与稳定性分类。符号求解(限时)优先,数值网格兜底并补充遗漏的根。"""
    params = req.get("params")
    defs = req.get("definitions")
    P = parse_expression(req["exprP"], params, defs)
    Q = parse_expression(req["exprQ"], params, defs)
    xr = req.get("xRange") or [-10, 10]
    yr = req.get("yRange") or [-10, 10]
    dom = (to_exact(xr[0]), to_exact(xr[1]), to_exact(yr[0]), to_exact(yr[1]))
    box = (float(xr[0]), float(xr[1]), float(yr[0]), float(yr[1]))
    data = {"boxText": "[%s, %s] × [%s, %s]" % tuple(sympy.sstr(v) for v in dom)}

    Jsym = sympy.Matrix([[diff(P, x), diff(P, y)], [diff(Q, x), diff(Q, y)]])

    def _symbolic():
        sols = _with_timeout(lambda: sympy.solve([P, Q], [x, y], dict=True), 8)
        if sols is None:
            return None
        out = []
        seen = set()
        for s in sols:
            sx, sy = s.get(x), s.get(y)
            if sx is None or sy is None:
                continue
            if not _real_in_box(sx, sy, dom):
                continue
            key = (sympy.sstr(sx), sympy.sstr(sy))
            if key in seen:
                continue
            seen.add(key)
            out.append((sx, sy))
        return out

    exact = safe(_symbolic, None)
    pts = list(exact) if exact is not None else []
    numeric = exact is None  # 符号求解彻底失败:全部为数值近似

    # 数值网格:符号失败时兜底,成功时补充其遗漏的根(如 sin 的负根);能还原精确式则还原
    def _exactify(v):
        """数值根坐标精确化:整数/简单分数直接转有理数;否则试 nsimplify(pi 等),不像则保留浮点。"""
        r = sympy.Rational(str(round(v, 9)))
        if r.q <= 100:
            return r
        e = _nsimplify_pass(v, _NSIMPLIFY_BASE)
        return e if e is not None else sympy.Float(v)
    for fx, fy in safe(lambda: _nsolve_grid([P, Q], box), []) or []:
        def _close(sx, sy):
            try:
                return (abs(float(sympy.N(sx - fx))) < 1e-8
                        and abs(float(sympy.N(sy - fy))) < 1e-8)
            except Exception:
                return False
        if any(_close(sx, sy) for sx, sy in pts):
            continue
        pair = (_exactify(fx), _exactify(fy))
        if any(isinstance(v, sympy.Float) for v in pair):
            numeric = True  # 含无法精确化的近似根
        pts.append(pair)

    def _sort_key(pt):
        return (float(sympy.N(pt[0])), float(sympy.N(pt[1])))
    pts.sort(key=_sort_key)

    equilibria = []
    for sx, sy in pts:
        J = Jsym.subs({x: sx, y: sy})
        eig = _eigen_list(J)
        entry = {
            "x": fmt(sx),
            "y": fmt(sy),
            "jacobian": [[fmt(J[0, 0]), fmt(J[0, 1])], [fmt(J[1, 0]), fmt(J[1, 1])]],
            "eigenvalues": [fmt(e) for e in eig] if eig else [],
            "classification": safe(lambda: _classify_jacobian(J), "无法分类"),
        }
        equilibria.append(entry)
    data["equilibria"] = equilibria
    data["numeric"] = numeric
    return data


def _nsolve_grid_1d(eqn, lo, hi):
    """数值兜底(一维):原点/区间中点 + 8 个等距初始猜测 + nsolve,去重并做残差检查。"""
    roots = []
    guesses = [0.0, (lo + hi) / 2]
    for i in range(8):
        guesses.append(lo + (i + 0.5) / 8 * (hi - lo))
    for g in guesses:
        try:
            r = float(sympy.nsolve(eqn, x, g, tol=1e-12, maxsteps=60, verify=False))
        except Exception:
            continue
        if not (lo <= r <= hi):
            continue
        try:
            if abs(float(eqn.subs(x, r).evalf())) > 1e-6:
                continue
        except Exception:
            continue
        if all(abs(r - p) > 1e-8 for p in roots):
            roots.append(r)
        if len(roots) >= 50:
            return roots
    return roots


def analyze_iter(req):
    """一维迭代 x_{n+1}=f(x_n) 分析:区间内不动点(解 f(x)=x)、各点乘子 f'(x*)
    与稳定性(|f'|<1 稳定,>1 不稳定,=1 临界)。符号求解(限时)优先,数值网格兜底并补充遗漏的根。"""
    params = req.get("params")
    defs = req.get("definitions")
    f = parse_expression(req["expr"], params, defs)
    xr = req.get("xRange") or [-10, 10]
    dom = Interval(to_exact(xr[0]), to_exact(xr[1]))
    lo, hi = float(xr[0]), float(xr[1])
    data = {"domainText": sympy.sstr(dom)}

    f1 = safe(lambda: diff(f, x), None)
    data["derivative"] = fmt(f1) if f1 is not None else {"error": True}

    eq = f - x

    def _symbolic():
        sol = _with_timeout(lambda: solveset(eq, x, domain=S.Reals), 8)
        if sol is None:
            return None
        return finite_in_domain(sol, dom)

    exact = safe(_symbolic, None)
    roots = list(exact) if exact else []
    numeric = exact is None  # 符号求解彻底失败:全部为数值近似

    # 数值网格:符号失败时兜底,成功时补充其遗漏的根(如超越方程);能还原精确式则还原
    def _exactify(v):
        r = sympy.Rational(str(round(v, 9)))
        if r.q <= 100:
            return r
        e = _nsimplify_pass(v, _NSIMPLIFY_BASE)
        return e if e is not None else sympy.Float(v)
    for fr in safe(lambda: _nsolve_grid_1d(eq, lo, hi), []) or []:
        def _close(sx):
            try:
                return abs(float(sympy.N(sx - fr))) < 1e-8
            except Exception:
                return False
        if any(_close(sx) for sx in roots):
            continue
        root = _exactify(fr)
        if isinstance(root, sympy.Float):
            numeric = True  # 含无法精确化的近似根
        roots.append(root)
    roots.sort(key=lambda r: float(sympy.N(r)))

    fixed = []
    for sx in roots:
        entry = {"x": fmt(sx)}
        if f1 is not None:
            m = safe(lambda: f1.subs(x, sx), None)
            if m is not None:
                entry["multiplier"] = fmt(m)
                entry["stability"] = safe(lambda: _iter_stability(m), "无法判定")
        fixed.append(entry)
    data["fixedPoints"] = fixed
    data["numeric"] = numeric
    return data


def _iter_stability(m):
    """一维映射不动点稳定性:|f'(x*)|<1 稳定,>1 不稳定,≈1 临界(无法判定)。"""
    a = abs(float(sympy.N(m)))
    if a < 1 - 1e-9:
        return "稳定"
    if a > 1 + 1e-9:
        return "不稳定"
    return "临界(|f'(x*)|=1,无法判定)"


def analyze_parametric(req):
    """参数曲线 x(t),y(t) 分析:导数、dy/dx、d²y/dx²、驻点、竖直切点与弧长。"""
    params = req.get("params")
    defs = req.get("definitions")
    t = sympy.Symbol("t")
    xt = parse_expression(req["exprX"], params, defs, extra={"t": t})
    yt = parse_expression(req["exprY"], params, defs, extra={"t": t})
    tr = req.get("tRange") or [-10, 10]
    a, b = to_exact(tr[0]), to_exact(tr[1])
    tdom = Interval(a, b)
    data = {"tRangeText": sympy.sstr(tdom)}

    dx = safe(lambda: diff(xt, t), None)
    dy = safe(lambda: diff(yt, t), None)
    data["dxdt"] = fmt(dx) if dx is not None else {"error": True}
    data["dydt"] = fmt(dy) if dy is not None else {"error": True}
    d1 = safe(lambda: sympy.simplify(dy / dx), None)
    data["dydx"] = fmt(d1) if d1 is not None else {"error": True}
    # d²y/dx² = (d/dt(dy/dx)) / ẋ
    d2 = safe(lambda: sympy.simplify(diff(dy / dx, t) / dx), None)
    data["d2ydx2"] = fmt(d2) if d2 is not None else {"error": True}

    # 参数方程在 t 区间内的特殊点(ẏ=0 驻点;ẋ=0 且 ẏ≠0 竖直切点)
    def _tpoints(eqn, exclude=None):
        if eqn is None:
            return {"error": True}
        sol = as_finite_list(solveset(eqn, t, domain=tdom))
        if sol is None:
            return {"error": True}
        pts = []
        for tv in sol:
            if exclude is not None:
                try:
                    if exclude.subs(t, tv) == 0:
                        continue
                except Exception:
                    pass
            p = fmt_point(xt.subs(t, tv), yt.subs(t, tv))
            p["t"] = fmt(tv)
            pts.append(p)
        return {"points": pts, "numeric": False}
    data["stationary"] = safe(lambda: _tpoints(dy), {"error": True})
    data["verticalTangents"] = safe(lambda: _tpoints(dx, exclude=dy), {"error": True})

    # 弧长 ∫√(ẋ² + ẏ²) dt(精确优先,数值兜底)
    def _arc():
        if dx is None or dy is None:
            return None
        return _integrate_maybe_numeric(sympy.sqrt(dx ** 2 + dy ** 2), a, b, var=t)
    arc = safe(_arc, None)
    if arc is None:
        data["arcLength"] = {"error": True}
    else:
        arc["aText"] = sympy.sstr(a)
        arc["bText"] = sympy.sstr(b)
        data["arcLength"] = arc

    return data


def _complex_in_box(val, dom):
    """判断复数解的实部/虚部是否落在视窗矩形内(通过数值检验)。"""
    try:
        c = complex(val.evalf())
    except Exception:
        return False
    return bool(dom[0] <= c.real <= dom[1] and dom[2] <= c.imag <= dom[3])


def analyze_complex(req):
    """复变函数 f(z) 的零点与极点分析(限视窗内 Re/Im 范围,z 经 extra 注入)。
    零点:符号优先(roots 给重数;solve 兜底,重数按 1),数值网格(解 re(f)=0 且 im(f)=0)
    兜底并补充遗漏的根;极点:有理函数经 together 取分母根(重数),非有理函数跳过并附说明。"""
    params = req.get("params")
    defs = req.get("definitions")
    f = parse_expression(req["expr"], params, defs, extra={"z": z})
    xr = req.get("xRange") or [-10, 10]
    yr = req.get("yRange") or [-10, 10]
    dom = (to_exact(xr[0]), to_exact(xr[1]), to_exact(yr[0]), to_exact(yr[1]))
    box = (float(xr[0]), float(xr[1]), float(yr[0]), float(yr[1]))
    data = {"boxText": "[%s, %s] × [%s, %s]" % tuple(sympy.sstr(v) for v in dom)}

    # 零点:符号优先(roots 给 {根: 重数};失败/空结果退回 solve,重数按 1)
    def _symbolic_zeros():
        r = _with_timeout(lambda: sympy.roots(f, z), 8)
        if r:
            return [(rt, m) for rt, m in r.items()]
        sol = _with_timeout(lambda: sympy.solve(f, z), 8)
        if sol is None:
            return None
        out = []
        seen = set()
        for s in sol:
            key = sympy.sstr(s)
            if key in seen:
                continue
            seen.add(key)
            out.append((s, 1))
        return out

    exact = safe(_symbolic_zeros, None)
    zeros = list(exact) if exact is not None else []
    numeric = exact is None  # 符号求解彻底失败:全部为数值近似

    # 数值网格:符号失败时兜底,成功时补充其遗漏的根(如 sin(z) 的负根);能还原精确式则还原
    def _exactify(v):
        """数值根坐标精确化:整数/简单分数直接转有理数;否则试 nsimplify(pi 等),不像则保留浮点。"""
        r = sympy.Rational(str(round(v, 9)))
        if r.q <= 100:
            return r
        e = _nsimplify_pass(v, _NSIMPLIFY_BASE)
        return e if e is not None else sympy.Float(v)

    def _reim_eqs():
        # 用 real 临时符号展开(模块级 x、y 未声明 real,直接代入会残留 re(x)/im(y),nsolve 无法求解)
        xr, yr = sympy.symbols("xr yr", real=True)
        fxy = sympy.expand_complex(f.subs(z, xr + sympy.I * yr))
        return [e.subs({xr: x, yr: y}) for e in (sympy.re(fxy), sympy.im(fxy))]

    eqs = safe(_reim_eqs, None)
    if eqs is not None:
        for fx, fy in safe(lambda: _nsolve_grid(eqs, box), []) or []:
            def _close(rt):
                try:
                    c = complex(rt.evalf())
                    return abs(c.real - fx) < 1e-8 and abs(c.imag - fy) < 1e-8
                except Exception:
                    return False
            if any(_close(rt) for rt, _ in zeros):
                continue
            pair = (_exactify(fx), _exactify(fy))
            if any(isinstance(v, sympy.Float) for v in pair):
                numeric = True  # 含无法精确化的近似根
            zeros.append((pair[0] + sympy.I * pair[1], 1))

    def _sort_key(item):
        try:
            c = complex(item[0].evalf())
            return (c.real, c.imag)
        except Exception:
            return (0.0, 0.0)
    zeros.sort(key=_sort_key)

    out_zeros = []
    for rt, m in zeros:
        if not _complex_in_box(rt, dom):
            continue
        out_zeros.append({
            "x": fmt(sympy.re(rt)), "y": fmt(sympy.im(rt)),
            "z": fmt(rt), "multiplicity": m,
        })
    data["zeros"] = out_zeros

    # 极点:仅处理有理函数(together 约分后取分母根,带重数);非有理函数跳过
    t = safe(lambda: sympy.together(f), f)
    if safe(lambda: bool(t.is_rational_function(z)), False):
        den = sympy.fraction(t)[1]
        droots = []
        if den.has(z):
            # 分母求根与零点同法(roots 优先,solve 兜底)
            def _den_roots():
                r = _with_timeout(lambda: sympy.roots(den, z), 8)
                if r:
                    return [(rt, m) for rt, m in r.items()]
                sol = _with_timeout(lambda: sympy.solve(den, z), 8)
                if sol is None:
                    return []
                return [(s, 1) for s in sol]
            droots = safe(_den_roots, []) or []
        out_poles = []
        for rt, m in droots:
            if not _complex_in_box(rt, dom):
                continue
            out_poles.append({
                "x": fmt(sympy.re(rt)), "y": fmt(sympy.im(rt)),
                "z": fmt(rt), "multiplicity": m,
            })
        data["poles"] = out_poles
    else:
        data["poles"] = []
        data["note"] = "非有理函数,极点检测跳过"
    data["numeric"] = numeric
    return data


def analyze_polar(req):
    """极坐标曲线 r=f(θ) 分析:dr/dθ、dy/dx、r 的极值点与弧长。"""
    params = req.get("params")
    defs = req.get("definitions")
    th = sympy.Symbol("th")
    expr = req["expr"]
    if "=" in expr:
        expr = expr.split("=", 1)[1]  # 去掉 r= 前缀
    expr = expr.replace("theta", "th").replace("θ", "th")
    r = parse_expression(expr, params, defs, extra={"th": th})
    tr = req.get("thRange") or [0, 6.283185307179586]
    a, b = to_exact(tr[0]), to_exact(tr[1])
    tdom = Interval(a, b)
    data = {"thRangeText": sympy.sstr(tdom)}

    dr = safe(lambda: diff(r, th), None)
    data["drdth"] = fmt(dr) if dr is not None else {"error": True}
    # dy/dx = (r′·sinθ + r·cosθ) / (r′·cosθ − r·sinθ)
    d1 = safe(lambda: sympy.simplify(
        (dr * sympy.sin(th) + r * sympy.cos(th)) / (dr * sympy.cos(th) - r * sympy.sin(th))), None)
    data["dydx"] = fmt(d1) if d1 is not None else {"error": True}

    # r 的极值点(dr/dθ = 0,限 θ 区间;点坐标为直角坐标,供前端打标记)
    def _extrema():
        if dr is None:
            return {"error": True}
        sol = as_finite_list(solveset(dr, th, domain=tdom))
        if sol is None:
            return {"error": True}
        dr2 = diff(r, th, 2)
        pts = []
        for tv in sol:
            rv = r.subs(th, tv)
            kind = "未知"
            try:
                v2 = dr2.subs(th, tv)
                if v2.is_Number:
                    if v2 > 0:
                        kind = "r 极小"
                    elif v2 < 0:
                        kind = "r 极大"
            except Exception:
                pass
            p = fmt_point(rv * sympy.cos(tv), rv * sympy.sin(tv))
            p["theta"] = fmt(tv)
            p["r"] = fmt(rv)
            p["kind"] = kind
            pts.append(p)
        return {"points": pts, "numeric": False}
    data["rExtrema"] = safe(_extrema, {"error": True})

    # 弧长 ∫√(r² + r′²) dθ(精确优先,数值兜底)
    def _arc():
        if dr is None:
            return None
        return _integrate_maybe_numeric(sympy.sqrt(r ** 2 + dr ** 2), a, b, var=th)
    arc = safe(_arc, None)
    if arc is None:
        data["arcLength"] = {"error": True}
    else:
        arc["aText"] = sympy.sstr(a)
        arc["bText"] = sympy.sstr(b)
        data["arcLength"] = arc

    return data


def gradient_field(req):
    """二元函数 f(x,y) 的梯度场:∇f = (∂f/∂x, ∂f/∂y)(供前端加为 2D 向量场)。
    表达式须同时含 x 与 y,否则报中文错。"""
    f = parse_expression(req["expr"], req.get("params"), req.get("definitions"))
    free = f.free_symbols
    if x not in free or y not in free:
        raise ValueError("梯度场需要同时含 x 和 y 的二元表达式,如 x^2+y^2")
    return {"gradX": fmt(diff(f, x)), "gradY": fmt(diff(f, y))}


def div_curl(req):
    """向量场的散度与旋度。
    2D {exprP, exprQ}:div = ∂P/∂x + ∂Q/∂y;curl = ∂Q/∂x − ∂P/∂y(标量,即旋度向量的 z 分量)。
    3D {exprP, exprQ, exprR}:div 另加 ∂R/∂z;curl 为向量
    (∂R/∂y − ∂Q/∂z, ∂P/∂z − ∂R/∂x, ∂Q/∂x − ∂P/∂y),以 {"x","y","z"} 三个 fmt 返回。
    可选 point [x0, y0(, z0)](支持 pi/sqrt(2) 等精确形式):附 atPoint 为该点处的值。"""
    params = req.get("params")
    defs = req.get("definitions")
    is3d = req.get("exprR") is not None
    extra = {"z": z} if is3d else None
    P = parse_expression(req["exprP"], params, defs, extra=extra)
    Q = parse_expression(req["exprQ"], params, defs, extra=extra)
    div = diff(P, x) + diff(Q, y)
    if is3d:
        R = parse_expression(req["exprR"], params, defs, extra=extra)
        div += diff(R, z)
        curl = (diff(R, y) - diff(Q, z), diff(P, z) - diff(R, x), diff(Q, x) - diff(P, y))
        data = {"div": fmt(div),
                "curl": {"x": fmt(curl[0]), "y": fmt(curl[1]), "z": fmt(curl[2])}}
    else:
        curl = diff(Q, x) - diff(P, y)
        data = {"div": fmt(div), "curl": fmt(curl)}

    pt = req.get("point")
    if pt:
        need = 3 if is3d else 2
        if len(pt) != need:
            raise ValueError("点的分量数(%d 个)与向量场维度(%d 维)不一致" % (len(pt), need))
        subs = {x: to_exact_arg(pt[0], params), y: to_exact_arg(pt[1], params)}
        if is3d:
            subs[z] = to_exact_arg(pt[2], params)
        at = {"div": fmt(div.subs(subs))}
        if is3d:
            at["curl"] = {"x": fmt(curl[0].subs(subs)),
                          "y": fmt(curl[1].subs(subs)),
                          "z": fmt(curl[2].subs(subs))}
        else:
            at["curl"] = fmt(curl.subs(subs))
        data["atPoint"] = at
    return data


ACTIONS = {"analyze2d": analyze2d, "analyze3d": analyze3d}


def curve_F(spec, params, definitions=None):
    """把曲线规格统一成 F(x, y)=0 左端:显式 expr → y-expr;隐式 'lhs=rhs' → lhs-rhs。"""
    expr = spec["expr"]
    if spec.get("kind") == "implicit" and "=" in expr:
        lhs, rhs = expr.split("=", 1)
        return parse_expression("(" + lhs + ")-(" + rhs + ")", params, definitions)
    return y - parse_expression(expr, params, definitions)


def _real_in_box(sx, sy, dom):
    """判断精确解是否为给定矩形内的实数点(通过数值检验)。"""
    try:
        cx = complex(sx.evalf())
        cy = complex(sy.evalf())
    except Exception:
        return False
    if abs(cx.imag) > 1e-9 or abs(cy.imag) > 1e-9:
        return False
    return bool(dom[0] <= cx.real <= dom[1] and dom[2] <= cy.real <= dom[3])


def _nsolve_grid(eqs, box):
    """数值兜底:原点/轴心 + 6x6 初始猜测网格 + nsolve,去重并做残差检查。"""
    pts = []
    guesses = [(0.0, 0.0), ((box[0] + box[1]) / 2, 0.0), (0.0, (box[2] + box[3]) / 2)]
    for i in range(6):
        for j in range(6):
            guesses.append((
                box[0] + (i + 0.5) / 6 * (box[1] - box[0]),
                box[2] + (j + 0.5) / 6 * (box[3] - box[2]),
            ))
    for gx, gy in guesses:
        try:
            sol = sympy.nsolve(eqs, [x, y], [gx, gy],
                               tol=1e-12, maxsteps=60, verify=False)
            sx, sy = float(sol[0]), float(sol[1])
        except Exception:
            continue
        if not (box[0] <= sx <= box[1] and box[2] <= sy <= box[3]):
            continue
        try:
            if any(abs(float(e.subs({x: sx, y: sy}).evalf())) > 1e-6 for e in eqs):
                continue
        except Exception:
            continue
        if all((sx - px) ** 2 + (sy - py) ** 2 > 1e-12 for px, py in pts):
            pts.append((sx, sy))
        if len(pts) >= 50:
            return pts
    return pts


def intersections(req):
    """两条 2D 曲线的交点:先符号求解,失败或无解时数值扫描兜底。"""
    params = req.get("params")
    defs = req.get("definitions")
    F = curve_F(req["curve1"], params, defs)
    G = curve_F(req["curve2"], params, defs)
    xr = req.get("xRange") or [-10, 10]
    yr = req.get("yRange") or [-10, 10]
    dom = (to_exact(xr[0]), to_exact(xr[1]), to_exact(yr[0]), to_exact(yr[1]))
    box = (float(xr[0]), float(xr[1]), float(yr[0]), float(yr[1]))

    # 符号求解限时 8s(与 analyze_system 同款的 _solve_points_symbolic);超时/失败走数值扫描兜底
    exact = safe(lambda: _solve_points_symbolic([F, G], dom), None)
    if exact:
        return {"points": exact, "numeric": False}

    pts = safe(lambda: _nsolve_grid([F, G], box), [])
    return {"points": [fmt_point(sympy.Float(px), sympy.Float(py)) for px, py in (pts or [])],
            "numeric": True}


def _line_vertical(x0):
    """竖直直线 x = x0 的展示格式。"""
    return {"text": "x = %s" % sympy.sstr(x0),
            "latex": "x = %s" % sympy.latex(x0)}


def tangent(req):
    """显函数 f(x) 在 x0 处的切线与法线:点、斜率、直线方程(精确符号)。"""
    params = req.get("params")
    f = parse_expression(req["expr"], params, req.get("definitions"))
    x0 = to_exact_arg(req["x0"], params)
    y0 = f.subs(x, x0)
    m = diff(f, x).subs(x, x0)
    line = sympy.expand(m * (x - x0) + y0)
    out = {"point": fmt_point(x0, y0), "slope": fmt(m), "line": fmt(line)}
    # 法线:m≠0 时斜率 -1/m;m=0 时为竖直直线 x=x0
    def _normal():
        if m.is_Number and m.is_finite:
            if m == 0:
                return {"vertical": True, "line": _line_vertical(x0)}
            mn = -1 / m
            ln = sympy.expand(mn * (x - x0) + y0)
            return {"vertical": False, "slope": fmt(mn), "line": fmt(ln)}
        return {"error": True}
    out["normal"] = safe(_normal, {"error": True})
    return out


def tangent_plane(req):
    """显式曲面 z=f(x,y) 在 (x0,y0) 处的切平面:z = z0 + fx·(x-x0) + fy·(y-y0)(精确符号)。
    附带偏导数值、法向量 (-fx, -fy, 1) 与 planeText(供前端 mathjs 编译加为图像)。"""
    params = req.get("params")
    f = parse_expression(req["expr"], params, req.get("definitions"))
    x0 = to_exact_arg(req["x0"], params)
    y0 = to_exact_arg(req["y0"], params)
    z0 = f.subs({x: x0, y: y0})
    fx0 = diff(f, x).subs({x: x0, y: y0})
    fy0 = diff(f, y).subs({x: x0, y: y0})
    plane = sympy.expand(z0 + fx0 * (x - x0) + fy0 * (y - y0))
    return {
        "point": {"x": fmt(x0), "y": fmt(y0), "z": fmt(z0)},
        "partialX": fmt(fx0),
        "partialY": fmt(fy0),
        "plane": fmt(plane),
        "planeText": sympy.sstr(plane),
        "normal": {"x": fmt(-fx0), "y": fmt(-fy0), "z": fmt(sympy.Integer(1))},
    }


def _snap_to_curve(F, x0, y0):
    """把近似点 (x0,y0) 投影到曲线 F=0 上:解 F=0 与最近点条件(位移向量平行于梯度),失败返回 None。"""
    gx = float(sympy.N(x0))
    gy = float(sympy.N(y0))
    Fx = diff(F, x)
    Fy = diff(F, y)
    cond = (x - gx) * Fy - (y - gy) * Fx
    sol = sympy.nsolve([F, cond], [x, y], [gx, gy], tol=1e-14, maxsteps=80, verify=False)
    sx, sy = float(sol[0]), float(sol[1])
    if abs(float(F.subs({x: sx, y: sy}).evalf())) > 1e-8:
        return None
    # 尽量还原为精确值(如吸附到 (3, 4) 而非 3.0000000001)
    ex, ey = sympy.nsimplify(sx), sympy.nsimplify(sy)
    if abs(float(ex) - sx) < 1e-9 and abs(float(ey) - sy) < 1e-9:
        return (ex, ey)
    return (sympy.Float(sx), sympy.Float(sy))


def tangent_implicit(req):
    """隐式曲线 F(x,y)=0 在 (x0,y0) 处的切线:m = -Fx/Fy(Fy=0 时竖直)。
    snap 为真时 (x0,y0) 视为近似点,先数值吸附到曲线上最近点;失败退回原点并保留残差提示。"""
    params = req.get("params")
    F = curve_F(req["curve"], params, req.get("definitions"))
    x0 = to_exact_arg(req["x0"], params)
    y0 = to_exact_arg(req["y0"], params)
    out = {}
    if req.get("snap"):
        pt = safe(lambda: _snap_to_curve(F, x0, y0), None)
        if pt is not None:
            x0, y0 = pt
            out["snapped"] = True
    Fx = diff(F, x).subs({x: x0, y: y0})
    Fy = diff(F, y).subs({x: x0, y: y0})
    out["point"] = fmt_point(x0, y0)
    fv = float(sympy.N(F.subs({x: x0, y: y0}))) if F.subs({x: x0, y: y0}).is_Number else None
    out["residual"] = fv  # |F(x0,y0)| 应≈0,供前端提示点是否在曲线上
    if Fy.is_Number and Fy != 0:
        m = sympy.simplify(-Fx / Fy)
        line = sympy.expand(m * (x - x0) + y0)
        out["slope"] = fmt(m)
        out["line"] = fmt(line)
        out["vertical"] = False
    elif Fx.is_Number and Fx != 0:
        out["vertical"] = True
        out["line"] = _line_vertical(x0)
    else:
        out["error"] = True  # 梯度为零(奇点),切线不存在
    return out


def _surface_F(req, params, definitions):
    """隐式曲面规格统一成 F(x,y,z):优先 lhs/rhs 字段,否则拆分含 '=' 的完整 expr;rhs 缺省为 0。"""
    extra = {"z": z}
    if req.get("expr"):
        expr = req["expr"]
        lhs, rhs = (expr.split("=", 1) + ["0"])[:2] if "=" in expr else (expr, "0")
    else:
        lhs, rhs = req["lhs"], req.get("rhs") or "0"
    return parse_expression("(" + lhs + ")-(" + rhs + ")", params, definitions, extra)


def _snap_to_surface(F, x0, y0, z0):
    """把近似点 (x0,y0,z0) 投影到曲面 F=0 上:解 F=0 与最近点条件(位移向量平行于 ∇F),失败返回 None。"""
    gx, gy, gz = float(sympy.N(x0)), float(sympy.N(y0)), float(sympy.N(z0))
    Fx, Fy, Fz = diff(F, x), diff(F, y), diff(F, z)
    # 位移 (x-gx, y-gy, z-gz) ∥ ∇F ⇔ 叉积为零(取两个独立分量)
    c1 = (x - gx) * Fy - (y - gy) * Fx
    c2 = (y - gy) * Fz - (z - gz) * Fy
    sol = sympy.nsolve([F, c1, c2], [x, y, z], [gx, gy, gz],
                       tol=1e-14, maxsteps=80, verify=False)
    sx, sy, sz = float(sol[0]), float(sol[1]), float(sol[2])
    if abs(float(F.subs({x: sx, y: sy, z: sz}).evalf())) > 1e-8:
        return None
    # 尽量还原为精确值(如吸附到 3 而非 3.0000000001);不够简洁则保留数值
    out = []
    for v in (sx, sy, sz):
        e = sympy.nsimplify(v)
        if abs(float(e) - v) < 1e-9 and len(sympy.sstr(e)) <= 24:
            out.append(e)
        else:
            out.append(sympy.Float(v))
    return tuple(out)


def _is_zero_num(v):
    """判断符号量数值上是否为零(非数值按非零处理,交给后续化简)。"""
    try:
        return abs(float(sympy.N(v))) < 1e-12
    except Exception:
        return False


def tangent_plane_implicit(req):
    """隐式曲面 F(x,y,z)=0 在 (x0,y0,z0) 处的切平面与单位法向量:∇F·(P-P0)=0。
    点不在曲面上时自动吸附到最近点(位移∥梯度),吸附失败报中文错;梯度为零(奇点)报中文错。
    Fz≠0 时附 explicitZ(显式形式 z=…,供前端「＋」加为 3D 显式曲面)。"""
    params = req.get("params")
    F = _surface_F(req, params, req.get("definitions"))
    x0 = to_exact_arg(req["x0"], params)
    y0 = to_exact_arg(req["y0"], params)
    z0 = to_exact_arg(req["z0"], params)
    subs_pt = {x: x0, y: y0, z: z0}
    snapped = False
    f0 = safe(lambda: float(sympy.N(F.subs(subs_pt))), None)
    if f0 is None or abs(f0) > 1e-8:
        pt = safe(lambda: _snap_to_surface(F, x0, y0, z0), None)
        if pt is None:
            res = ("%.6g" % f0) if f0 is not None else "无法求值"
            raise ValueError("点不在曲面上(|F|≈%s),且自动吸附到最近点失败,请调整切点坐标" % res)
        x0, y0, z0 = pt
        subs_pt = {x: x0, y: y0, z: z0}
        snapped = True
    Fx = diff(F, x).subs(subs_pt)
    Fy = diff(F, y).subs(subs_pt)
    Fz = diff(F, z).subs(subs_pt)
    if _is_zero_num(Fx) and _is_zero_num(Fy) and _is_zero_num(Fz):
        raise ValueError("该点处梯度为零(奇点),切平面不存在")
    plane = sympy.expand(Fx * (x - x0) + Fy * (y - y0) + Fz * (z - z0))
    norm = sympy.sqrt(Fx ** 2 + Fy ** 2 + Fz ** 2)
    out = {
        "point": {"x": fmt(x0), "y": fmt(y0), "z": fmt(z0)},
        "gradient": {"x": fmt(Fx), "y": fmt(Fy), "z": fmt(Fz)},
        "plane": fmt(plane),
        "planeText": sympy.sstr(plane),
        "normal": {"x": fmt(Fx / norm), "y": fmt(Fy / norm), "z": fmt(Fz / norm)},
        "snapped": snapped,
    }
    if Fz.is_number and not _is_zero_num(Fz):
        ez = sympy.expand(z0 - (Fx / Fz) * (x - x0) - (Fy / Fz) * (y - y0))
        out["explicitZ"] = fmt(ez)
    return out


def integral(req):
    """显函数 f(x) 在 [a, b] 上的定积分(精确符号,限时 5s;超时按失败处理)。"""
    params = req.get("params")
    f = parse_expression(req["expr"], params, req.get("definitions"))
    a = to_exact_arg(req["a"], params)
    b = to_exact_arg(req["b"], params)
    val = _with_timeout(lambda: sympy.integrate(f, (x, a, b)), 5)
    if val is None:
        raise ValueError("积分计算超时(被积函数过于复杂)")
    return {"value": fmt(val), "aText": sympy.sstr(a), "bText": sympy.sstr(b)}


def _integrate_maybe_numeric(integrand, a, b, var=x):
    """先求精确积分(限时);超时或得不到初等结果(残留 Integral)时退化为数值积分。"""
    val = _with_timeout(lambda: sympy.integrate(integrand, (var, a, b)), 5)
    if val is not None and not val.has(sympy.Integral):
        return {"value": fmt(val), "numeric": False}
    return {"value": fmt(_numeric_integral(integrand, a, b, var)), "numeric": True}


def _numeric_integral(integrand, a, b, var=x):
    """数值积分:优先 mpmath(lambdify 后直接求积,对 |·| 拐点更准),失败退回 sympy.N。"""
    try:
        import mpmath as mp
        fl = sympy.lambdify(var, integrand, "mpmath")
        mp.mp.dps = 15
        return sympy.Float(mp.quad(fl, [float(a), float(b)]), 12)
    except Exception:
        return sympy.N(sympy.Integral(integrand, (var, a, b)), 12)


def areabetween(req):
    """两曲线间面积:∫|f-g| (精确),附带有符号积分 ∫(f-g)。"""
    params = req.get("params")
    f = parse_expression(req["expr1"], params, req.get("definitions"))
    g = parse_expression(req["expr2"], params, req.get("definitions"))
    a = to_exact_arg(req["a"], params)
    b = to_exact_arg(req["b"], params)
    out = {"aText": sympy.sstr(a), "bText": sympy.sstr(b)}
    area = safe(lambda: _integrate_maybe_numeric(sympy.Abs(f - g), a, b), None)
    if area is not None:
        out["area"] = area["value"]
        out["areaNumeric"] = area["numeric"]
    signed = safe(lambda: _integrate_maybe_numeric(f - g, a, b), None)
    if signed is not None:
        out["signed"] = signed["value"]
        out["signedNumeric"] = signed["numeric"]
    if area is None and signed is None:
        raise ValueError("积分失败")
    return out


def arclength(req):
    """曲线弧长:∫√(1+f'²) dx,多数情形只有数值解。"""
    params = req.get("params")
    f = parse_expression(req["expr"], params, req.get("definitions"))
    a = to_exact_arg(req["a"], params)
    b = to_exact_arg(req["b"], params)
    integrand = sympy.sqrt(1 + diff(f, x) ** 2)
    out = _integrate_maybe_numeric(integrand, a, b)
    out["aText"] = sympy.sstr(a)
    out["bText"] = sympy.sstr(b)
    return out


def volume(req):
    """绕 x 轴旋转体体积:V = π∫f² dx。"""
    params = req.get("params")
    f = parse_expression(req["expr"], params, req.get("definitions"))
    a = to_exact_arg(req["a"], params)
    b = to_exact_arg(req["b"], params)
    out = _integrate_maybe_numeric(sympy.pi * f ** 2, a, b)
    out["aText"] = sympy.sstr(a)
    out["bText"] = sympy.sstr(b)
    return out


def _path_parametrization(path, params, definitions, t):
    """路径规格统一成关于 t 的参数式 (xt, yt, a, b, 描述文本):
    param 参数曲线(exprX/exprY/tRange,端点支持 pi 等精确形式);
    segment 线段(p1/p2 两端点,内部线性参数化 t ∈ [0, 1])。"""
    pkind = (path or {}).get("kind")
    if pkind == "param":
        xt = parse_expression(path["exprX"], params, definitions, extra={"t": t})
        yt = parse_expression(path["exprY"], params, definitions, extra={"t": t})
        tr = path.get("tRange") or [-10, 10]
        a = to_exact_arg(tr[0], params)
        b = to_exact_arg(tr[1], params)
        desc = "x=%s, y=%s" % (sympy.sstr(xt), sympy.sstr(yt))
        return xt, yt, a, b, desc
    if pkind == "segment":
        p1, p2 = path.get("p1"), path.get("p2")
        if not p1 or not p2 or len(p1) != 2 or len(p2) != 2:
            raise ValueError("线段路径需要 p1 与 p2 两个端点,各含 [x, y] 两个分量")
        x1 = to_exact_arg(p1[0], params)
        y1 = to_exact_arg(p1[1], params)
        x2 = to_exact_arg(p2[0], params)
        y2 = to_exact_arg(p2[1], params)
        xt = x1 + t * (x2 - x1)
        yt = y1 + t * (y2 - y1)
        desc = "(%s, %s) → (%s, %s)" % (sympy.sstr(x1), sympy.sstr(y1),
                                        sympy.sstr(x2), sympy.sstr(y2))
        return xt, yt, sympy.Integer(0), sympy.Integer(1), desc
    raise ValueError("未知路径类型:%s(支持 param 参数曲线与 segment 线段)" % pkind)


def line_integral(req):
    """平面曲线 C 上的线积分(精确符号积分限时 5s,失败时 mpmath 数值兜底)。
    kind='scalar':∫C f ds = ∫ f(x(t),y(t))·√(ẋ²+ẏ²) dt(标量场,exprF 为 f(x,y))
    kind='vector':∫C P dx + Q dy = ∫ (P·ẋ + Q·ẏ) dt(向量场,exprP/exprQ 为分量)
    path:{kind:'param', exprX, exprY, tRange} 参数曲线,或 {kind:'segment', p1, p2} 线段。
    返回 {value, exact, integrand, pathText, aText, bText, note?}。"""
    params = req.get("params")
    defs = req.get("definitions")
    t = sympy.Symbol("t")
    xt, yt, a, b, desc = _path_parametrization(req.get("path"), params, defs, t)
    dx, dy = diff(xt, t), diff(yt, t)
    subs = {x: xt, y: yt}
    kind = req.get("kind")
    if kind == "scalar":
        f = parse_expression(req["exprF"], params, defs)
        integrand = f.subs(subs, simultaneous=True) * sympy.sqrt(dx ** 2 + dy ** 2)
    elif kind == "vector":
        P = parse_expression(req["exprP"], params, defs)
        Q = parse_expression(req["exprQ"], params, defs)
        integrand = (P.subs(subs, simultaneous=True) * dx
                     + Q.subs(subs, simultaneous=True) * dy)
    else:
        raise ValueError("未知积分类型:%s(支持 scalar 标量场与 vector 向量场)" % kind)
    # 先化简(如 √(sin²+cos²)→1):被积函数更简洁,精确积分成功率更高
    integrand = safe(lambda: sympy.trigsimp(integrand), integrand)
    res = _integrate_maybe_numeric(integrand, a, b, var=t)
    out = {"value": res["value"], "exact": not res["numeric"],
           "integrand": fmt(integrand), "pathText": desc,
           "aText": sympy.sstr(a), "bText": sympy.sstr(b)}
    if res["numeric"]:
        out["note"] = "无法求出精确解,结果为数值近似"
    return out


def _integrate_maybe_numeric_2d(integrand, xa, xb, ya, yb):
    """矩形域二重积分:整体符号积分(限时 5s)优先,失败或残留 Integral 时 mpmath 二维数值兜底。
    双重符号积分多数情形不可行,实际大多走数值路径。"""
    val = _with_timeout(lambda: sympy.integrate(integrand, (x, xa, xb), (y, ya, yb)), 5)
    if val is not None and not val.has(sympy.Integral):
        return {"value": fmt(val), "numeric": False}
    return {"value": fmt(_numeric_double_integral(integrand, xa, xb, ya, yb)), "numeric": True}


def _numeric_double_integral(integrand, xa, xb, ya, yb):
    """二维数值积分:mpmath 嵌套 quad(外层对 y、内层对 x);失败退回 sympy.N。"""
    try:
        import mpmath as mp
        fl = sympy.lambdify((x, y), integrand, "mpmath")
        mp.mp.dps = 15
        box = [float(v) for v in (xa, xb, ya, yb)]
        v = mp.quad(lambda yy: mp.quad(lambda xx: fl(xx, yy), [box[0], box[1]]),
                    [box[2], box[3]])
        return sympy.Float(v, 12)
    except Exception:
        return sympy.N(sympy.Integral(integrand, (x, xa, xb), (y, ya, yb)), 12)


def surface_integral(req):
    """显式曲面 z=f(x,y) 在矩形 [x0,x1]×[y0,y1] 上的曲面积分。
    kind='scalar':∬S g dS = ∬ g(x,y,f(x,y))·√(1+fx²+fy²) dA(exprF 为曲面,exprG 为标量场 g(x,y,z))
    kind='flux':∬S F·n dS = ∬ (−P·fx − Q·fy + R) dA,F=(P,Q,R)(exprP/exprQ/exprR,可含 z),
        取上侧朝向 n dS = (−fx, −fy, 1) dA(结果附 note 说明)。
    二重符号积分(限时)优先,失败走 mpmath 二维数值积分。
    返回 {value, exact, integrand, domainText, note?}。"""
    params = req.get("params")
    defs = req.get("definitions")
    extra = {"z": z}
    f = parse_expression(req["exprF"], params, defs)
    xr = req.get("xRange") or [-1, 1]
    yr = req.get("yRange") or [-1, 1]
    xa, xb = to_exact_arg(xr[0], params), to_exact_arg(xr[1], params)
    ya, yb = to_exact_arg(yr[0], params), to_exact_arg(yr[1], params)
    fx, fy = diff(f, x), diff(f, y)
    subs = {z: f}
    kind = req.get("kind")
    orientation = None
    if kind == "scalar":
        g = parse_expression(req["exprG"], params, defs, extra=extra)
        integrand = g.subs(subs, simultaneous=True) * sympy.sqrt(1 + fx ** 2 + fy ** 2)
    elif kind == "flux":
        P = parse_expression(req["exprP"], params, defs, extra=extra)
        Q = parse_expression(req["exprQ"], params, defs, extra=extra)
        R = parse_expression(req["exprR"], params, defs, extra=extra)
        integrand = (-P.subs(subs, simultaneous=True) * fx
                     - Q.subs(subs, simultaneous=True) * fy
                     + R.subs(subs, simultaneous=True))
        orientation = "取上侧朝向 n dS = (−∂z/∂x, −∂z/∂y, 1) dA"
    else:
        raise ValueError("未知积分类型:%s(支持 scalar 标量场与 flux 通量)" % kind)
    # 先化简:被积函数更简洁,精确积分成功率更高
    integrand = safe(lambda: sympy.trigsimp(integrand), integrand)
    res = _integrate_maybe_numeric_2d(integrand, xa, xb, ya, yb)
    out = {"value": res["value"], "exact": not res["numeric"],
           "integrand": fmt(integrand),
           "domainText": "[%s, %s] × [%s, %s]" % (sympy.sstr(xa), sympy.sstr(xb),
                                                  sympy.sstr(ya), sympy.sstr(yb))}
    notes = []
    if orientation:
        notes.append(orientation)
    if res["numeric"]:
        notes.append("无法求出精确解,结果为数值近似(mpmath 二维数值积分)")
    if notes:
        out["note"] = ";".join(notes)
    return out


def taylor(req):
    """f 在 x0 处的 n 阶泰勒多项式(去 O 项);polyText 供前端 mathjs 编译绘图。"""
    params = req.get("params")
    f = parse_expression(req["expr"], params, req.get("definitions"))
    x0 = to_exact_arg(req["x0"], params)
    n = int(req.get("n") or 4)
    n = max(1, min(n, 32))
    poly = sympy.series(f, x, x0, n + 1).removeO()
    poly = sympy.simplify(sympy.expand(poly))  # simplify 化掉 log(E) 等未约简形式
    return {
        "poly": fmt(poly),
        "polyText": sympy.sstr(poly),
        "x0Text": sympy.sstr(x0),
        "nText": str(n),
    }


def riemann(req):
    """黎曼和:left/right/midpoint/trapezoid,先精确求和(限时),失败数值兜底。"""
    params = req.get("params")
    f = parse_expression(req["expr"], params, req.get("definitions"))
    a = to_exact_arg(req["a"], params)
    b = to_exact_arg(req["b"], params)
    n = int(req.get("n") or 8)
    if n < 1 or n > 10 ** 6:
        raise ValueError("n 须为 1..10^6 的整数")
    method = req.get("method") or "left"
    k = symbols("k", integer=True)
    h = (b - a) / n
    if method == "left":
        term, lo, hi = f.subs(x, a + k * h) * h, 0, n - 1
    elif method == "right":
        term, lo, hi = f.subs(x, a + k * h) * h, 1, n
    elif method == "midpoint":
        term, lo, hi = f.subs(x, a + (k + Rational(1, 2)) * h) * h, 0, n - 1
    elif method == "trapezoid":
        term = (f.subs(x, a + k * h) + f.subs(x, a + (k + 1) * h)) * h / 2
        lo, hi = 0, n - 1
    else:
        raise ValueError("未知 method: %s" % method)

    exact = _with_timeout(lambda: sympy.summation(term, (k, lo, hi)), 5)
    if exact is not None:
        val = sympy.nsimplify(exact) if exact.is_Number else exact
        out = {"value": fmt(val), "numeric": False}
    else:
        fl = sympy.lambdify(x, f, "math")
        af, bf = float(a), float(b)
        hf = (bf - af) / n
        if method == "left":
            s = sum(fl(af + i * hf) for i in range(0, n)) * hf
        elif method == "right":
            s = sum(fl(af + i * hf) for i in range(1, n + 1)) * hf
        elif method == "midpoint":
            s = sum(fl(af + (i + 0.5) * hf) for i in range(0, n)) * hf
        else:
            s = sum((fl(af + i * hf) + fl(af + (i + 1) * hf)) for i in range(0, n)) * hf / 2
        out = {"value": fmt(sympy.Float(s, 12)), "numeric": True}
    out["aText"] = sympy.sstr(a)
    out["bText"] = sympy.sstr(b)
    out["nText"] = str(n)
    out["methodText"] = {"left": "左矩形", "right": "右矩形",
                         "midpoint": "中点矩形", "trapezoid": "梯形"}[method]
    return out


def regression(req):
    """最小二乘多项式回归(1/2 次):正规方程精确求解(分数系数)。"""
    xs = [to_exact(v) for v in req["xs"]]
    ys = [to_exact(v) for v in req["ys"]]
    deg = int(req.get("degree") or 1)
    if deg not in (1, 2):
        raise ValueError("仅支持 1 次或 2 次回归")
    if len(xs) != len(ys) or len(xs) < deg + 1:
        raise ValueError("点数不足(至少需要 %d 个点)" % (deg + 1))
    # 正规方程:A c = b,A[i][j] = Σx^(i+j),b[i] = Σ x^i y(升幂基 1, x, x²)
    m = deg + 1
    S = [sum(xv ** p for xv in xs) for p in range(2 * deg + 1)]
    T = [sum((xv ** i) * yv for xv, yv in zip(xs, ys)) for i in range(m)]
    A = sympy.Matrix(m, m, lambda i, j: S[i + j])
    bv = sympy.Matrix(m, 1, lambda i, _: T[i])
    sol = A.inv() * bv  # 奇异时抛异常,由外层捕获
    coeffs_asc = [sympy.nsimplify(sol[i]) for i in range(m)]  # 升幂
    poly = sum(c * x ** i for i, c in enumerate(coeffs_asc))
    out = {
        "coeffs": [fmt(c) for c in reversed(coeffs_asc)],  # 降幂返回,便于阅读
        "poly": fmt(sympy.expand(poly)),
        "polyText": sympy.sstr(sympy.expand(poly)),
        "degree": deg,
    }
    # 决定系数 R²(数值)
    try:
        ybar = sum(ys) / len(ys)
        ss_tot = sum((yv - ybar) ** 2 for yv in ys)
        ss_res = sum((yv - sum(c * xv ** i for i, c in enumerate(coeffs_asc))) ** 2
                     for xv, yv in zip(xs, ys))
        if ss_tot != 0:
            out["r2"] = round(float(1 - ss_res / ss_tot), 8)
    except Exception:
        pass
    return out


# ---------- 通用 CAS 运算(自由代数:化简/展开/因式分解/求解/极限/不定积分/n 阶导数) ----------
# 处理器命名带 cas_ 前缀,避免遮蔽模块顶部从 sympy 导入的 simplify/limit

def _cas_expr(req):
    """解析请求表达式;含 '=' 的方程形式统一转成 lhs-rhs(隐式曲线按左端减右端处理)。"""
    expr = req["expr"]
    if "=" in expr:
        lhs, rhs = expr.split("=", 1)
        expr = "(" + lhs + ")-(" + rhs + ")"
    return parse_expression(expr, req.get("params"), req.get("definitions"))


def cas_simplify(req):
    e = _cas_expr(req)
    # simplify 对复杂表达式可能久算不出,限时 8s(解析在限时外,保留解析错误信息)
    r = _with_timeout(lambda: sympy.simplify(e), 8)
    if r is None:
        raise ValueError("化简超时(表达式过于复杂)")
    return {"result": fmt(r)}


# 坐标精确化候选常量:pi、E、常见平方根(黄金比例作兜底,避免 e 被表示成 φ 组合等丑形式)
_NSIMPLIFY_BASE = [sympy.pi, sympy.E, sympy.sqrt(2), sympy.sqrt(3), sympy.sqrt(5)]


def _nsimplify_pass(fv, consts):
    """一趟 nsimplify + 相对误差守卫;不像「简洁精确值」时返回 None。"""
    exact = sympy.nsimplify(fv, consts, full=False)
    if exact.is_Integer:
        return None  # 整数与小数显示一致,无需提示
    if exact.is_Rational and exact.q > 10 ** 4:
        return None  # 分母过大:只是小数的有理回显,不算简洁精确值
    if sympy.count_ops(exact) > 6:
        return None  # 形式过于复杂:nsimplify 硬凑出的组合,不算简洁精确值
    try:
        ev = float(exact.evalf())
    except Exception:
        return None
    if abs(ev - fv) > 1e-9 * max(1.0, abs(fv)):
        return None  # 还原结果与原值不吻合,不可信
    return exact


def _nsimplify_one(fv, consts):
    """单值还原:先试基础常量,失败后追加黄金比例再试一趟。"""
    if fv != fv or abs(fv) == float("inf"):
        return None
    exact = _nsimplify_pass(fv, consts)
    if exact is None:
        exact = _nsimplify_pass(fv, consts + [sympy.GoldenRatio])
    return exact


def nsimplify_point(req):
    """把近似坐标尽力还原为精确式(sqrt(2)、pi/4 等);不像精确值时对应 changed=False。
    可选 constants:额外候选常量字符串列表(如 "sqrt(7)"、"ln(2)")。"""
    consts = list(_NSIMPLIFY_BASE)
    for c in req.get("constants") or []:
        v = safe(lambda: sympy.sympify(
            str(c), locals={"pi": sympy.pi, "e": sympy.E, "E": sympy.E,
                            "sqrt": sympy.sqrt, "ln": sympy.log, "log": sympy.log}), None)
        if v is not None and v.is_number:
            consts.append(v)
    out = {"changedX": False, "changedY": False}
    ex = safe(lambda: _nsimplify_one(float(req["x"]), consts), None)
    if ex is not None:
        out["x"] = fmt(ex)
        out["changedX"] = True
    if req.get("y") is not None:
        ey = safe(lambda: _nsimplify_one(float(req["y"]), consts), None)
        if ey is not None:
            out["y"] = fmt(ey)
            out["changedY"] = True
    return out


def cas_expand(req):
    e = _cas_expr(req)
    r = _with_timeout(lambda: sympy.expand(e), 8)
    if r is None:
        raise ValueError("展开超时(表达式过于复杂)")
    return {"result": fmt(r)}


def cas_factor(req):
    e = _cas_expr(req)
    r = _with_timeout(lambda: sympy.factor(e), 8)
    if r is None:
        raise ValueError("因式分解超时(表达式过于复杂)")
    return {"result": fmt(r)}


def solve_eq(req):
    """方程(或表达式 = 0)关于 x 的实数解;可选 xRange 限定区间;无实数解时附复数解提示。"""
    f = _cas_expr(req)
    xr = req.get("xRange")
    domain = S.Reals
    out = {}
    if xr:
        iv = Interval(to_exact(xr[0]), to_exact(xr[1]))
        domain = domain.intersect(iv)
        out["domainText"] = sympy.sstr(iv)
    sol = _with_timeout(lambda: as_finite_list(solveset(f, x, domain=domain)), 8)
    if sol is None:
        out["error"] = True  # 求解超时或解集无法枚举
        return out
    out["solutions"] = [fmt(s) for s in sol]
    if not sol:
        csol = _with_timeout(lambda: as_finite_list(solveset(f, x, domain=S.Complexes)), 8)
        if csol:
            out["complexSolutions"] = [fmt(s) for s in csol]
            out["note"] = "无实数解,仅复数解"
        else:
            out["note"] = "无实数解"
    return out


def cas_limit(req):
    """expr 在 point 处的极限;point 支持 oo/-oo/pi/sqrt(2) 等,dir 为 + 或 -(缺省双侧)。"""
    params = req.get("params")
    f = parse_expression(req["expr"], params, req.get("definitions"))
    pt = to_exact_arg(req["point"], params)
    d = req.get("dir")
    v = _with_timeout(
        lambda: sympy.limit(f, x, pt, dir=d) if d in ("+", "-") else sympy.limit(f, x, pt), 8)
    if v is None:
        raise ValueError("极限计算超时(表达式过于复杂)")
    out = {"value": fmt(v), "pointText": sympy.sstr(pt)}
    if d in ("+", "-"):
        out["dirText"] = d
    return out


def integrate_indef(req):
    """不定积分(关于 x,限时);得不到初等原函数时以 unevaluated + note 提示。"""
    f = parse_expression(req["expr"], req.get("params"), req.get("definitions"))
    F = _with_timeout(lambda: sympy.integrate(f, x), 5)
    if F is None or F.has(sympy.Integral):
        return {"unevaluated": True, "note": "无法求出初等原函数(或计算超时)"}
    return {"result": fmt(F)}


def diff_n(req):
    """n 阶导数(n 取 1–5)。"""
    f = parse_expression(req["expr"], req.get("params"), req.get("definitions"))
    n = int(req.get("n") or 1)
    if n < 1 or n > 5:
        raise ValueError("阶数 n 取 1–5 的整数")
    r = _with_timeout(lambda: diff(f, x, n), 8)
    if r is None:
        raise ValueError("求导超时(表达式过于复杂)")
    return {"result": fmt(r), "nText": str(n)}


# ---------- 分步求导 / 分步积分(类 Wolfram 分步讲解:中文规则名 + LaTeX) ----------

_STEP_CAP = 40  # 步数上限;超出则回退为「直接给出结果」的单步


def _d_latex(u, du):
    """单步求导等式的 LaTeX:d/dx(u) = du。"""
    return r"\frac{d}{dx}\left(%s\right) = %s" % (sympy.latex(u), sympy.latex(du))


def _i_latex(integrand, var, result):
    """单步积分等式的 LaTeX:∫f dv = F。"""
    out = r"\int %s \, d%s" % (sympy.latex(integrand), sympy.latex(var))
    if result is not None:
        out += " = %s" % sympy.latex(result)
    return out


# 一元基本初等函数的外层导数(链式法则用):函数名 → (中文名, 外层导函数)
_DIFF_FUNCS = {
    sympy.sin: ("sin", sympy.cos),
    sympy.cos: ("cos", lambda u: -sympy.sin(u)),
    sympy.tan: ("tan", lambda u: sympy.sec(u) ** 2),
    sympy.exp: ("exp", sympy.exp),
    sympy.log: ("ln", lambda u: 1 / u),
}


def _diff_steps(e, steps, state):
    """递归按求导法则分解 e(关于 x),步骤追加到 steps,返回 e 的导数。
    法则覆盖:常数、幂、和差、常数倍、乘法、商式、指数、链式;其余走 sympy 基本公式。
    步数超限时置 state['overflow'] 并退化为不带步骤的直接求导。"""
    if len(steps) >= _STEP_CAP:
        state["overflow"] = True
    if state.get("overflow"):
        return diff(e, x)
    if not e.has(x):
        steps.append({"title": "常数法则", "latex": _d_latex(e, 0)})
        return sympy.Integer(0)
    if e == x:
        steps.append({"title": "幂函数法则", "latex": _d_latex(x, 1)})
        return sympy.Integer(1)
    if e.is_Add:
        parts = [_diff_steps(a, steps, state) for a in e.args]
        d = sympy.Add(*parts)
        steps.append({"title": "和差法则", "latex": _d_latex(e, d),
                      "note": "逐项分别求导后相加"})
        return d
    if e.is_Mul:
        const = [a for a in e.args if not a.has(x)]
        var = [a for a in e.args if a.has(x)]
        c = sympy.Mul(*const)
        # 负幂因子视为分母,凑出商式法则 (u/v^m)
        nums, dens = [], []
        for a in var:
            if a.is_Pow:
                b, ex = a.as_base_exp()
                if ex.is_number and ex.could_extract_minus_sign():
                    dens.append((b, -ex))
                    continue
            nums.append(a)
        if len(dens) == 1 and len(nums) <= 1:
            u = nums[0] if nums else sympy.Integer(1)
            v, m = dens[0]
            du = _diff_steps(u, steps, state) if u.has(x) else sympy.Integer(0)
            dv = _diff_steps(v, steps, state)
            d = c * (du * v - m * u * dv) / v ** (m + 1)
            steps.append({"title": "商式法则", "latex": _d_latex(e, d),
                          "note": "(u/v)' = (u'·v - u·v') / v^2"})
            return d
        if len(var) == 1:
            du = _diff_steps(var[0], steps, state)
            d = c * du
            steps.append({"title": "常数倍法则", "latex": _d_latex(e, d),
                          "note": "常数因子提到导数符号外"})
            return d
        parts = [_diff_steps(a, steps, state) for a in var]
        terms = [parts[i] * sympy.Mul(*[var[j] for j in range(len(var)) if j != i])
                 for i in range(len(var))]
        d = c * sympy.Add(*terms)
        steps.append({"title": "乘法法则", "latex": _d_latex(e, d),
                      "note": "(u·v)' = u'·v + u·v'"})
        return d
    if e.is_Pow:
        b, ex = e.as_base_exp()
        if not ex.has(x):
            if b == x:
                d = ex * x ** (ex - 1)
                steps.append({"title": "幂函数法则", "latex": _d_latex(e, d),
                              "note": "d/dx x^n = n·x^(n-1)"})
                return d
            db = _diff_steps(b, steps, state)
            d = ex * b ** (ex - 1) * db
            steps.append({"title": "幂函数法则 + 链式法则", "latex": _d_latex(e, d),
                          "note": "d/dx u^n = n·u^(n-1)·u'"})
            return d
        if not b.has(x):
            base_d = e if b == sympy.E else e * sympy.log(b)
            if ex == x:
                steps.append({"title": "指数函数法则", "latex": _d_latex(e, base_d)})
                return base_d
            dex = _diff_steps(ex, steps, state)
            d = base_d * dex
            steps.append({"title": "指数函数法则 + 链式法则", "latex": _d_latex(e, d),
                          "note": "d/dx a^u = a^u·ln(a)·u'"})
            return d
        d = diff(e, x)
        steps.append({"title": "对数求导法", "latex": _d_latex(e, d),
                      "note": "底数与指数都含 x,先取对数再求导"})
        return d
    if e.is_Function and len(e.args) == 1:
        u = e.args[0]
        known = _DIFF_FUNCS.get(e.func)
        if known is not None:
            name, fprime = known
            if u == x:
                d = fprime(x)
                steps.append({"title": "基本初等函数求导", "latex": _d_latex(e, d)})
                return d
            du = _diff_steps(u, steps, state)
            d = fprime(u) * du
            steps.append({"title": "链式法则", "latex": _d_latex(e, d),
                          "note": "外层 %s 的导数,再乘以内层 u 的导数" % name})
            return d
        d = diff(e, x)
        steps.append({"title": "基本函数求导", "latex": _d_latex(e, d),
                      "note": "按基本初等函数导数公式(必要时含链式法则)"})
        return d
    d = diff(e, x)
    steps.append({"title": "直接求导", "latex": _d_latex(e, d)})
    return d


def cas_diff_steps(req):
    """分步求导:{expr} → {steps: [{title, latex, note?}], result: fmt(导数)};
    步骤过多或超时则回退为「直接求导」单步;彻底失败时返回 {unevaluated, note}。"""
    f = parse_expression(req["expr"], req.get("params"), req.get("definitions"))
    steps, state = [], {}
    result = _with_timeout(lambda: _diff_steps(f, steps, state), 5)
    if result is None:
        result = _with_timeout(lambda: diff(f, x), 5)
        if result is None:
            return {"unevaluated": True, "note": "求导计算超时"}
        steps = [{"title": "直接求导", "latex": _d_latex(f, result),
                  "note": "分步求导超时,直接给出结果"}]
    elif state.get("overflow"):
        steps = [{"title": "直接求导", "latex": _d_latex(f, result),
                  "note": "步骤过多(超过 %d 步),直接给出结果" % _STEP_CAP}]
    steps.append({"title": "结果", "latex": _d_latex(f, result)})
    return {"steps": steps, "result": fmt(result)}


# manualintegrate 规则树节点类名 → 中文规则名(未列出的类名去 Rule 后缀兜底)
_INT_RULE_NAMES = {
    "ConstantRule": "常数积分",
    "ConstantTimesRule": "常数倍法则",
    "PowerRule": "幂函数积分",
    "AddRule": "分项积分",
    "URule": "换元积分",
    "PartsRule": "分部积分",
    "CyclicPartsRule": "分部积分(循环求解)",
    "TrigRule": "三角函数积分",
    "SinRule": "三角函数积分",
    "CosRule": "三角函数积分",
    "ExpRule": "指数函数积分",
    "ReciprocalRule": "倒数积分",
    "LogRule": "对数函数积分",
    "ArctanRule": "反正切积分",
    "ArctanhRule": "反双曲正切积分",
    "ArcsinRule": "反正弦积分",
    "RewriteRule": "改写被积函数",
    "CompleteSquareRule": "配方",
    "PiecewiseRule": "分段积分",
    "TrigSubstitutionRule": "三角换元",
    "SqrtLinearRule": "根式积分",
    "SqrtQuadraticRule": "根式积分",
    "ErfRule": "误差函数积分",
}


def _int_rule_title(rule):
    name = type(rule).__name__
    return _INT_RULE_NAMES.get(name, "积分法则(%s)" % name.replace("Rule", ""))


def _emit_int_steps(rule, steps, state):
    """把 manualintegrate 的规则树展平成步骤列表(父规则在前,子规则随后)。"""
    if len(steps) >= _STEP_CAP:
        state["overflow"] = True
        return
    name = type(rule).__name__
    var = rule.variable
    integrand = rule.integrand
    if name == "AlternativeRule":
        # 嵌套的 AlternativeRule 只保留一条提示,避免重复噪声
        if not (steps and steps[-1]["title"] == "尝试方法"
                and steps[-1]["latex"] == _i_latex(integrand, var, None)):
            steps.append({"title": "尝试方法",
                          "latex": _i_latex(integrand, var, None),
                          "note": "存在多种可行路径,采用其中第一种方法"})
        _emit_int_steps(rule.alternatives[0], steps, state)
        return
    if name == "DontKnowRule":
        r = _with_timeout(lambda: sympy.integrate(integrand, var), 5)
        steps.append({"title": "超出分步能力",
                      "latex": _i_latex(integrand, var, r),
                      "note": "此步超出分步能力,直接给出结果"})
        return
    result = safe(lambda: manualintegrate(integrand, var), None)
    step = {"title": _int_rule_title(rule), "latex": _i_latex(integrand, var, result)}
    if name == "URule":
        step["note"] = "令 u = %s,化为关于 u 的积分" % sympy.sstr(rule.u_func)
    elif name == "PartsRule":
        step["note"] = "取 u = %s,dv = (%s) dx;∫u dv = u·v - ∫v du" % (
            sympy.sstr(rule.u), sympy.sstr(rule.dv))
    elif name == "ConstantTimesRule":
        step["note"] = "常数因子 %s 提到积分号外" % sympy.sstr(rule.constant)
    elif name == "RewriteRule":
        step["note"] = "先改写为 %s" % sympy.sstr(rule.rewritten)
    elif name == "AddRule":
        step["note"] = "逐项分别积分"
    elif name == "ErfRule":
        step["note"] = "结果不是初等函数,用误差函数 erf 表示"
    steps.append(step)
    for sub in getattr(rule, "substeps", None) or []:
        _emit_int_steps(sub, steps, state)
    sub = getattr(rule, "substep", None)
    if sub is not None and not isinstance(sub, list):
        _emit_int_steps(sub, steps, state)
    sub2 = getattr(rule, "second_step", None)
    if sub2 is not None:
        _emit_int_steps(sub2, steps, state)


def cas_integral_steps(req):
    """分步积分:{expr} → {steps, result};基于 manualintegrate 规则树(限时 5s)。
    无法分步/超时时回退 integrate() 单步;彻底失败返回 {unevaluated, note}。"""
    f = parse_expression(req["expr"], req.get("params"), req.get("definitions"))
    steps, state = [], {}
    rule = _with_timeout(lambda: integral_steps(f, x), 5)

    def _walk():
        _emit_int_steps(rule, steps, state)
        return True

    if rule is not None and not _with_timeout(_walk, 5):
        steps, state = [], {"overflow": True}  # 遍历超时:丢弃半成品,回退
    if not steps or state.get("overflow"):
        F = _with_timeout(lambda: sympy.integrate(f, x), 5)
        if F is None or F.has(sympy.Integral):
            return {"unevaluated": True, "note": "无法求出初等原函数(或计算超时)"}
        steps = [{"title": "直接积分", "latex": _i_latex(f, x, F),
                  "note": "此题超出分步能力,直接给出结果"}]
        steps.append({"title": "结果", "latex": _i_latex(f, x, F) + " + C"})
        return {"steps": steps, "result": fmt(F)}
    F = safe(lambda: manualintegrate(f, x), None)
    if F is None or F.has(sympy.Integral):
        F = _with_timeout(lambda: sympy.integrate(f, x), 5)
    if F is None or F.has(sympy.Integral):
        return {"steps": steps, "unevaluated": True,
                "note": "无法求出初等原函数(或计算超时)"}
    steps.append({"title": "结果", "latex": _i_latex(f, x, F) + " + C"})
    return {"steps": steps, "result": fmt(F)}


ACTIONS.update({
    "analyze_implicit": analyze_implicit,
    "analyze_system": analyze_system,
    "analyze_iter": analyze_iter,
    "analyze_complex": analyze_complex,
    "analyze_parametric": analyze_parametric,
    "analyze_polar": analyze_polar,
    "gradient_field": gradient_field,
    "div_curl": div_curl,
    "intersections": intersections,
    "tangent": tangent,
    "tangentImplicit": tangent_implicit,
    "tangent_plane": tangent_plane,
    "tangent_plane_implicit": tangent_plane_implicit,
    "integral": integral,
    "areabetween": areabetween,
    "arclength": arclength,
    "volume": volume,
    "line_integral": line_integral,
    "surface_integral": surface_integral,
    "taylor": taylor,
    "riemann": riemann,
    "regression": regression,
    "simplify": cas_simplify,
    "nsimplify_point": nsimplify_point,
    "expand": cas_expand,
    "factor": cas_factor,
    "solve_eq": solve_eq,
    "limit": cas_limit,
    "integrate_indef": integrate_indef,
    "diff_n": diff_n,
    "cas_diff_steps": cas_diff_steps,
    "cas_integral_steps": cas_integral_steps,
})


def _cap_payload(o):
    """递归截断响应里所有超长字符串:任何字段都不超过 _STR_CAP,保证响应体积有界(单行 JSON)。"""
    if isinstance(o, str):
        return _cap_str(o)
    if isinstance(o, list):
        return [_cap_payload(v) for v in o]
    if isinstance(o, dict):
        return {k: _cap_payload(v) for k, v in o.items()}
    return o


def main():
    # 就绪握手:全部 import 与模块级初始化完成后通知主进程(单行 JSON,无 id 字段)
    print(json.dumps({"ready": True}), flush=True)
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        if len(line) > _MAX_LINE:
            # 超长请求直接拒绝:不解析、不回显原文;id 为 null,主进程匹配不到 pending 会忽略(按超时兜底)
            sys.stderr.write("拒绝超长请求(长度 %d,上限 %d)\n" % (len(line), _MAX_LINE))
            sys.stderr.flush()
            print(json.dumps({"id": None, "ok": False,
                              "error": "请求过长(超过 %d 字符),已拒绝" % _MAX_LINE},
                             ensure_ascii=False), flush=True)
            continue
        try:
            req = json.loads(line)
        except Exception as e:
            # 非法 JSON:尽力从原文捞出 id(main.js 序列化时 id 在末尾,取最后一个匹配),
            # 让调用方立即失败而非干等超时;捞不到则为 null(主进程忽略,行为与之前一致);
            # 错误写 stderr 便于排查,不回显原文(可能很长)
            ms = re.findall(r'"id"\s*:\s*(-?\d+)', line)
            rid = int(ms[-1]) if ms else None
            sys.stderr.write("请求格式错误(非法 JSON,长度 %d):%s\n" % (len(line), e))
            sys.stderr.flush()
            print(json.dumps({"id": rid, "ok": False, "error": "请求格式错误"},
                             ensure_ascii=False), flush=True)
            continue
        if not isinstance(req, dict):
            # JSON 合法但不是对象(如数组/数字):无法取 id,同样快速失败
            sys.stderr.write("请求格式错误(非 JSON 对象):%s\n" % type(req).__name__)
            sys.stderr.flush()
            print(json.dumps({"id": None, "ok": False, "error": "请求格式错误"},
                             ensure_ascii=False), flush=True)
            continue
        rid = req.get("id")
        try:
            action = ACTIONS.get(req.get("action"))
            if action is None:
                raise ValueError("未知 action: %s" % req.get("action"))
            data = action(req)
            resp = {"id": rid, "ok": True, "data": data}
        except Exception as e:
            resp = {"id": rid, "ok": False, "error": "%s: %s" % (type(e).__name__, e)}
        print(json.dumps(_cap_payload(resp), ensure_ascii=False), flush=True)


if __name__ == "__main__":
    try:
        main()
    except Exception:
        traceback.print_exc(file=sys.stderr)
        sys.exit(1)
