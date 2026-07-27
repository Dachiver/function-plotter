// 内置使用手册数据(纯数据 + 过滤逻辑,不触 DOM,可在 Node 中直接测试)
// HELP_SECTIONS:条目 { id, category, title, keywords, html };html 为可信的本地静态内容,模态框直接 innerHTML
// 分类固定为 HELP_CATEGORIES 中的十个;条目按分类聚集排列(模态框按首现顺序生成分类列表)
// filterHelp:标题前缀匹配 > 标题包含 > 关键词/正文包含(大小写不敏感);同排名短标题在前,再按原顺序

export const HELP_CATEGORIES = [
  '快速上手', '输入语法', '界面导览', '微积分工具', '微分方程与向量',
  '3D', '数据与拟合', '导出与分享', '快捷键', '常见问题',
];

export const HELP_SECTIONS = [
  // ---------- 快速上手 ----------
  {
    id: 'quick-start',
    category: '快速上手',
    title: '五分钟上手:画第一条曲线',
    keywords: '上手 入门 新手 快速 示例 sin 圆 隐式',
    html: `
      <p>在左侧「表达式」输入框键入 <code>sin(x)</code> 回车,曲线立即出现;再试 <code>x^2/4</code>。
      每个表达式占函数列表一行,自动分配颜色。</p>
      <p>首次启动(无任何存档)会自动载入 <code>sin(x)</code> 与「三叶玫瑰线」两个示例,
      并自动打开本手册(仅此一次)。</p>
      <p>隐式曲线直接写方程:<code>x^2+y^2=9</code> 画圆。想让圆不变形,到顶栏「⚙ 设置」勾选「等轴(1:1)」。</p>
      <p>「添加函数」下方的示例下拉框可一键加载三叶玫瑰线、蝴蝶曲线、圆环面等示例(自动配好设置)。</p>`,
  },
  {
    id: 'quick-param',
    category: '快速上手',
    title: '滑杆参数与动画',
    keywords: '参数 滑杆 动画 slider param 播放',
    html: `
      <p>展开侧栏「参数与动画」,依次填 名称 <code>a</code>、最小值 <code>-5</code>、最大值 <code>5</code>、初值 <code>1</code>,点「+」。</p>
      <p>然后添加 <code>sin(a*x)</code>:<code>a</code> 被识别为参数。拖动滑杆曲线实时变化;点参数行的 ▶ 在最小/最大值间往复动画。</p>
      <p>动画可经顶栏「导出」菜单录成 WebM 视频、GIF 或 PNG 帧序列。</p>`,
  },
  {
    id: 'quick-analysis',
    category: '快速上手',
    title: '分析一个函数(精确符号)',
    keywords: '分析 零点 极值 渐近线 导数 cas 上手',
    html: `
      <p>添加 <code>(x^2-2)/(x-1)</code>,在函数列表该行点「分析」:右侧给出定义域/值域、导数、零点、
      极值、拐点、渐近线、奇偶性等精确结果(LaTeX 排版)。</p>
      <p>再点「CAS」可做化简、展开、因式分解、求解、极限、不定积分、n 阶导数,以及分步求导/分步积分。</p>
      <p>分析/CAS 依赖内嵌 Python SymPy;状态栏显示「符号计算:不可用」时见「常见问题」。</p>`,
  },

  // ---------- 输入语法 ----------
  {
    id: 'syntax-basics',
    category: '输入语法',
    title: '基本约定(mathjs 语法)',
    keywords: '乘方 对数 log ln 隐式乘法 pi e 常量 精确形式 弧度',
    html: `
      <ul>
        <li>乘方用 <code>^</code>(<code>**</code> 会自动转为 <code>^</code>):<code>x^2</code>、<code>e^x</code>;</li>
        <li><code>log(x)</code> 是自然对数 ln(<code>ln(</code> 会自动转为 <code>log(</code>);常用对数 <code>log10(x)</code>;任意底 <code>log(x, b)</code>;</li>
        <li>隐式乘法:<code>3x</code>、<code>2(x+1)</code>(变量之间建议写 <code>*</code>,如 <code>3*x*y</code>);</li>
        <li>常量 <code>pi</code>、<code>e</code>;三角函数一律弧度;</li>
        <li>工具的边界/切点框接受精确形式:<code>pi</code>、<code>sqrt(2)</code>、<code>e</code> 及参数表达式;</li>
        <li>提交前自动纠错并在输入框下方提示(如「已自动将 ** 转为 ^」):<code>**</code>→<code>^</code>、
        <code>ln(</code>→<code>log(</code>、<code>arcsin/arccos/arctan</code>→<code>asin/acos/atan</code>、
        全角符号→半角、<code>×÷</code>→<code>* /</code>、上标 <code>¹²³</code>→<code>^1^2^3</code>、
        <code>π</code>→<code>pi</code>、<code>√</code>→<code>sqrt</code>;</li>
        <li>输入时实时校验(约 300ms 防抖),错误即时显示在输入框下方;添加成功时对易误判类型
        显示「已识别为:…」提示(如二元无等号 → 3D 曲面并提示隐式写法;顶层逗号 → 参数曲线/向量场);</li>
        <li>输入框带自动补全(↑↓ 选择,Enter/Tab 接受,Esc 关闭);粘贴 LaTeX(如 <code>\frac{x^2}{2}</code>)自动转换。</li>
      </ul>`,
  },
  {
    id: 'syntax-explicit',
    category: '输入语法',
    title: '显式函数 y=f(x) 与 z=f(x,y)',
    keywords: '显式 显函数 2d 3d 曲面 explicit',
    html: `
      <p>只含 <code>x</code> → 2D 曲线:<code>sin(x)</code>、<code>x^3-3*x</code>、<code>5</code>(水平线)。</p>
      <p>同时含 <code>x</code> 和 <code>y</code>(无等号)→ 3D 曲面:<code>x^2-y^2</code>、<code>sin(sqrt(x^2+y^2))</code>,
      自动切到 3D 视图。</p>`,
  },
  {
    id: 'syntax-implicit',
    category: '输入语法',
    title: '隐式曲线与隐式曲面',
    keywords: '隐式 圆 方程 implicit 球面',
    html: `
      <p>含等号且两边有 <code>x</code>、<code>y</code> → 2D 隐式曲线:<code>x^2+y^2=9</code>(圆)、
      <code>x^3+y^3=3*x*y</code>(笛卡尔叶形线)。</p>
      <p>出现 <code>z</code> → 3D 隐式曲面:<code>x^2+y^2+z^2=64</code>(球面)、<code>x^2+y^2-z^2=1</code>(单叶双曲面)。</p>
      <p>等号只能有一个;单独的 <code>z+1</code> 这类写法不支持。</p>`,
  },
  {
    id: 'syntax-parametric',
    category: '输入语法',
    title: '参数曲线(t)与参数曲面(u,v)',
    keywords: '参数方程 参数曲线 参数曲面 摆线 螺旋 圆环面 parametric',
    html: `
      <p>顶层逗号分隔分量;曲线用 <code>t</code>:<code>cos(t), sin(t)</code>(圆)、
      <code>t-sin(t), 1-cos(t)</code>(摆线)、<code>cos(t), sin(t), t/3</code>(3D 螺旋线);
      也可全带前缀 <code>x=cos(t)^3, y=sin(t)^3</code>。</p>
      <p>三分量用 <code>u,v</code> 两个参数 → 参数曲面:<code>(3+cos(v))*cos(u), (3+cos(v))*sin(u), sin(v)</code>(圆环面)。</p>
      <p>t 与 u、v 不能混用;t/u/v/θ 范围在侧栏「视图设置 → 参数范围」调整(改后点「应用范围」)。</p>`,
  },
  {
    id: 'syntax-polar',
    category: '输入语法',
    title: '极坐标 r=f(θ)',
    keywords: '极坐标 玫瑰线 心脏线 theta polar',
    html: `
      <p><code>r=cos(3*θ)</code>(三叶玫瑰线)、<code>r=1+sin(θ)</code>(心脏线)、<code>r=5</code>(圆);
      θ 也可拼写为 <code>theta</code>。</p>
      <p>θ 范围默认 0 到 2π(「视图设置 → 参数范围」);搭配「设置 → 极坐标网格」效果更好。
      θ 只能用于极坐标方程,混用 x 会报错。</p>`,
  },
  {
    id: 'syntax-inequality',
    category: '输入语法',
    title: '不等式区域(2D)',
    keywords: '不等式 区域 着色 inequality',
    html: `
      <p><code>&lt;</code>、<code>&gt;</code>、<code>&lt;=</code>、<code>&gt;=</code> 之一 → 区域着色,
      严格不等式边界画虚线:<code>y&gt;x^2</code>、<code>x^2+y^2&lt;=9</code>、<code>x&gt;=-3</code>(竖直半平面)。</p>
      <p>一次只支持一个不等号(组合定义域用 <code>{…}</code> 后缀);暂不支持三维不等式。</p>`,
  },
  {
    id: 'syntax-point-vf',
    category: '输入语法',
    title: '点与向量场',
    keywords: '点 坐标 向量场 vector field point',
    html: `
      <p>点:<code>(1, 2)</code>(2D)、<code>(1, 2, 3)</code>(3D)、<code>P=(a, 2)</code>(命名点,坐标可含可变参数,不能含变量)。</p>
      <p>向量场:两分量用 x、y → 平面场 <code>(-y, x)</code>(旋转)、<code>(x, -y)</code>(鞍点);
      三分量用 x、y、z → 空间场 <code>(-y, x, 0)</code>。分量里不要混 t/u/v。</p>`,
  },
  {
    id: 'syntax-contour-iter',
    category: '输入语法',
    title: '等值线 contour 与蛛网图 iter',
    keywords: '等值线 等高线 contour 迭代 蛛网图 iter logistic 不动点',
    html: `
      <p>等值线:<code>contour(x^2+y^2)</code>(自动等高距)或 <code>contour(x^2-y^2, 0, 1, 4)</code>(指定高度,
      可用精确形式/参数);f 必须同时含 x、y。</p>
      <p>蛛网图:<code>iter(cos(x), 0.5, 30)</code> 画一维映射迭代折线;
      <code>iter(r*x*(1-x), 0.2, 80)</code>(Logistic 映射,r 为可变参数)。
      迭代次数 n 取 1–1000;「分析」给出迭代序列与不动点稳定性。</p>`,
  },
  {
    id: 'syntax-complex',
    category: '输入语法',
    title: '复变函数 f(z)=…(域着色)',
    keywords: '复变 复数 域着色 domain coloring 零点 极点 complex',
    html: `
      <p>定义自变量恰为 <code>z</code> 的命名函数 → 复变域着色(色相=辐角,明暗=模):
      <code>f(z)=z^2-1</code>、<code>f(z)=(z^2-1)/(z^2+1)</code>、<code>f(z)=sin(z)</code>。</p>
      <p>「分析」给出零点、极点,并可将 |f(z)| 模曲面(解析景观)加为 3D 图像。</p>`,
  },
  {
    id: 'syntax-named-pw',
    category: '输入语法',
    title: '命名函数与分段 pw',
    keywords: '命名函数 定义 分段 piecewise pw f(x)',
    html: `
      <p><code>f(x)=x^2</code> 定义并直接画出;之后可调用:<code>f(x-1)+2</code>、<code>g(x)=f(x)/4</code>。
      自变量恰为 (x,y) → 3D 曲面;恰为 z → 复变;其它仅注册定义不画图。</p>
      <p>分段:<code>pw(x&lt;0, x^2, x)</code>(条件,值 成对,最后一个为默认值);
      <code>pw(x&lt;-2, -2, x&gt;2, 2, sin(x))</code>。无默认值且都不满足 → 该段不画。</p>
      <p>函数名不能与内置函数/常量/可变参数重名;不支持递归。</p>`,
  },
  {
    id: 'syntax-domain-params',
    category: '输入语法',
    title: '定义域后缀 {…} 与可变参数',
    keywords: '定义域 限制 大括号 domain 参数 声明',
    html: `
      <p>表达式后可跟一个或多个 <code>{不等式}</code> 限制定义域:
      <code>sqrt(x){x&gt;0}</code>、<code>r=θ/2{θ&gt;0}</code>、<code>y&lt;sin(x){x&gt;-3}{x&lt;3}</code>。
      条件为单个不等式,变量须与图形类型匹配,可含可变参数。</p>
      <p>除 x/y/z/t/u/v/θ 之外的字母(如 <code>a</code>)必须先在「参数与动画」面板声明为可变参数,
      否则报「未识别的符号」。带 {…} 的隐式曲线/不等式走 CPU 渲染(略慢)。</p>`,
  },
  {
    id: 'syntax-dist',
    category: '输入语法',
    title: '分布与特殊函数(内置)',
    keywords: '分布 正态 二项 泊松 t 卡方 erf normalpdf cdf 特殊函数',
    html: `
      <p>可直接在表达式中调用:<code>erf(x)</code>、<code>normalpdf(x, μ, σ)</code> / <code>normalcdf(x, μ, σ)</code>、
      <code>binompdf(n, p, k)</code>、<code>poissonpdf(λ, k)</code>、<code>tpdf(x, ν)</code> / <code>tcdf(x, ν)</code>、
      <code>chisqpdf(x, k)</code>(以及底层 gammaln/betainc/gammainc)。</p>
      <p>例:<code>normalpdf(x, 0, 1)</code> 画标准正态曲线;离散分布 k 非整数时为 0,配 <code>floor(x)</code> 画阶梯。
      「统计分布」工具可免记参数直接绘制。</p>`,
  },
  {
    id: 'syntax-errors',
    category: '输入语法',
    title: '常见报错与注意事项',
    keywords: '报错 错误 未识别 符号 注意 语法错误',
    html: `
      <ul>
        <li>乘方是 <code>^</code>、<code>log</code> 是 ln:<code>x**2</code>、<code>ln(x)</code> 等会自动转换
        (见「基本约定」自动纠错),不再报错;</li>
        <li>未声明的字母报「未识别的符号」——先到「参数与动画」声明;报错会附带建议:
        可拆成已知符号拼接的(如 <code>xy</code>)提示是否想写 <code>x*y</code>,
        其余提示去「参数与动画」添加;</li>
        <li>θ 只用于极坐标;t/u/v 只用于参数式;z 只用于隐式方程与复变定义;</li>
        <li>等号、不等号各最多一个;参数方程最多 3 个分量,前缀要么全带要么全不带;</li>
        <li>调用的函数名必须已知(mathjs 内置、pw/分布函数、已定义的命名函数)。</li>
      </ul>`,
  },

  // ---------- 界面导览 ----------
  {
    id: 'ui-menus',
    category: '界面导览',
    title: '菜单栏与顶栏',
    keywords: '菜单 文件 编辑 视图 帮助 顶栏 设置 精度 主题',
    html: `
      <p><b>菜单栏</b>:文件(新建/打开/保存/分享/各导出项/退出)、编辑(撤销/重做/文本模式)、
      视图(重置/等轴/π 刻度/极网格/对数轴/锁定/主题/开发者工具)、
      帮助(命令搜索… Ctrl+K/使用手册 F1/关于)。</p>
      <p><b>顶栏</b>:2D/3D 页签、撤销重做、精度滑杆(1–10,控制隐式采样密度)、
      「⚙ 设置」下拉(主题/重置/等轴/π 刻度/极网格/对数轴/锁定视口)、「导出」下拉、
      「🔍 命令」(Ctrl+K)、「? 帮助」(F1)。
      菜单动作与界面按钮完全等价,并全部收录在 Ctrl+K 命令搜索中。</p>`,
  },
  {
    id: 'ui-sidebar',
    category: '界面导览',
    title: '侧栏与信息面板',
    keywords: '侧栏 表达式 函数列表 文本模式 文件夹 参数 视图设置 信息面板',
    html: `
      <p><b>侧栏三组手风琴</b>:表达式(添加函数/示例/函数列表;列表行可编辑、显隐、分析、CAS、删除,
      支持拖拽排序与文件夹分组)、参数与动画(滑杆)、视图设置(坐标范围/3D 外观/参数范围)。</p>
      <p>函数列表头部:「文本模式」批量编辑全部表达式(行首 # 隐藏,支持查找替换;应用后分组解散)、
      新建文件夹、全隐/全显、清空(可撤销)。</p>
      <p><b>信息面板</b>(右侧):「分析」页签 = 函数信息 + 追踪 + 工具手风琴;「数据」页签 = 数据与拟合 + 数值表格。</p>`,
  },
  {
    id: 'ui-status-cmdk',
    category: '界面导览',
    title: '状态栏、画布交互与 Ctrl+K',
    keywords: '状态栏 画布 缩放 平移 命令搜索 ctrl+k 角落',
    html: `
      <p>状态栏三段:悬停坐标 | 当前模式(追踪/斜率场/区域选择/数字化/录制) |
      符号计算状态(「不可用」时旁边出现「重试」按钮,点击尝试重启符号服务)。</p>
      <p>画布:拖拽平移、滚轮缩放;Shift+滚轮只缩放 x 轴,Alt+滚轮只缩放 y 轴;右下角 ＋/−/⌂ 缩放与重置;
      「锁定视口」开启后滚轮与拖拽失效。</p>
      <p>Ctrl+K(或顶栏「🔍 命令」按钮、菜单「帮助 → 命令搜索…」)打开命令搜索:
      输入即过滤,↑↓ 选择、Enter 执行;收录全部菜单动作、工具定位与示例库。</p>`,
  },

  // ---------- 微积分工具 ----------
  {
    id: 'tool-trace',
    category: '微积分工具',
    title: '追踪(悬停取点,点击锁定)',
    keywords: '追踪 取点 锁定 精确坐标 trace',
    html: `
      <p>勾选「追踪」后,悬停画布自动吸附到最近曲线上的点并显示坐标;点击锁定该点,
      锁定点自动填入切线工具的切点。</p>
      <p>锁定点经符号计算还原精确坐标(如 (π/6, 1/2)),与十进制近似叠加显示。</p>`,
  },
  {
    id: 'tool-calc',
    category: '微积分工具',
    title: '微积分:切线 / 积分 / 弧长 / 体积 / 面积 / 泰勒 / 黎曼和',
    keywords: '切线 积分 弧长 体积 面积 泰勒 黎曼和 taylor riemann 微积分',
    html: `
      <ul>
        <li><b>切线</b>:选显/隐函数,填切点(隐函数的 y₀ 留空自动吸附)→ 切线与法线方程;</li>
        <li><b>积分</b>:选函数与区间 → 精确值 + 数值,区域着色;</li>
        <li><b>弧长 / 体积</b>:同一函数与区间,∫√(1+f′²)dx / π∫f²dx;</li>
        <li><b>面积</b>:两条曲线之间的面积(自动判断上下);</li>
        <li><b>泰勒</b>:展开点 x₀、阶数 n(1–32),多项式可「＋」加为图像;</li>
        <li><b>黎曼和</b>:左/右/中点/梯形,画矩形近似(矩形最多画 400 个,求和按实际 n 计算)。</li>
      </ul>
      <p>边界/切点接受精确形式:<code>pi</code>、<code>sqrt(2)</code>、<code>e</code> 及参数表达式。</p>`,
  },
  {
    id: 'tool-intersect-roi',
    category: '微积分工具',
    title: '交点与区域选择(ROI)',
    keywords: '交点 区域 框选 roi 缩放 区域内积分 区域内拟合',
    html: `
      <p><b>交点</b>:选两条曲线 → 在当前视图范围内求交点,打点并列出坐标。</p>
      <p><b>区域选择</b>:进入框选模式拖拽出矩形;框内拖动移动、拖四角调整,Esc 退出。随后可:
      区域内积分(选 2D 显函数,对选区 x 范围做 Simpson 数值积分并着色)、
      区域内拟合(对选区内数据点做线性/二次最小二乘,虚线显示)、缩放到区域、清除。</p>`,
  },
  {
    id: 'tool-cas',
    category: '微积分工具',
    title: 'CAS 运算与分步讲解',
    keywords: 'cas 化简 展开 因式分解 求解 极限 不定积分 n阶导数 分步',
    html: `
      <p>函数列表的「CAS」按钮(支持 2D/3D 显函数与 2D 隐式曲线;参数/极坐标请用「分析」):</p>
      <ul>
        <li>化简 / 展开 / 因式分解(隐式作用于左端减右端);</li>
        <li>求解:= 0 的实数解(限当前视图 x 范围);</li>
        <li>极限:极限点支持 <code>pi</code>、<code>oo</code>、<code>-oo</code>,方向可选双侧/左/右;</li>
        <li>不定积分;n 阶导数(n 取 1–5);</li>
        <li><b>分步求导 / 分步积分</b>(仅 2D 显函数):逐步展示链式/乘法/商式/换元/分部等法则。</li>
      </ul>
      <p>显函数的结果带「＋」可直接加为图像。</p>`,
  },

  // ---------- 微分方程与向量 ----------
  {
    id: 'tool-slope',
    category: '微分方程与向量',
    title: '斜率场与解曲线',
    keywords: '斜率场 微分方程 解曲线 ode rk4 点击',
    html: `
      <p>输入 y′ = F(x,y) 的右端(如 <code>x+y</code>),点「场」显示/隐藏斜率场。</p>
      <p>填种子 (x₀, y₀) 点「解曲线」画一条 RK4 数值解;斜率场显示期间<b>直接点击画布</b>也能添加解曲线
      (上限 30 条,超出丢弃最旧);「清除解曲线」清空。</p>`,
  },
  {
    id: 'tool-phase',
    category: '微分方程与向量',
    title: '相图与向量场分析',
    keywords: '相图 向量场 流线 零倾线 平衡点 散度 旋度 phase',
    html: `
      <p>先添加 2D 向量场(如 <code>(-y, x)</code>),在「相图」下拉选中 → 画流线 + 零倾线
      (P=0 橙色虚线、Q=0 紫色虚线);再点一次隐藏。</p>
      <p>对向量场点「分析」:平衡点分类(稳定/不稳定结点、鞍点、焦点、中心等)、散度与旋度
      (标量场可「＋」加为 contour 等值线);3D 向量场给出散度与旋度(旋度场可加为 3D 向量场)。</p>`,
  },

  // ---------- 3D ----------
  {
    id: '3d-types',
    category: '3D',
    title: '3D 图形类型与导航',
    keywords: '3d 曲面 导航 旋转 视角 轨道',
    html: `
      <p>3D 类型:显式曲面 z=f(x,y)(直接写二元表达式)、隐式曲面 F(x,y,z)=0、3D 参数曲线(t)、
      参数曲面(u,v)、3D 点、3D 向量场;添加后自动切到 3D 视图。</p>
      <p>导航:拖拽旋转、滚轮缩放、右键拖拽平移。x/y 范围同 2D;z 范围仅用于 3D 隐式曲面,
      显式曲面自动适配 z。</p>`,
  },
  {
    id: '3d-appearance',
    category: '3D',
    title: '3D 外观:等高线投影 / 不透明度 / 双面',
    keywords: '等高线投影 不透明度 双面 透明背景 外观 3d',
    html: `
      <p>「视图设置」中:等高线投影(在 z=zMin 平面画显式曲面的 8 条等间距等高线)、
      曲面不透明度(0.2–1)、双面渲染(关闭后仅渲染正面)、透明背景 PNG(导出 3D PNG 时用)。</p>`,
  },
  {
    id: 'tool-3d',
    category: '3D',
    title: '3D 工具:切平面与截面',
    keywords: '切平面 法向量 截面 平面 交线 3d tangent plane',
    html: `
      <p><b>切平面</b>:选 3D 曲面(显式或隐式),填切点(隐式曲面的 z₀ 近似即可,自动吸附到曲面)
      → 画出切平面,给出精确切平面方程与法向量/单位法向量。</p>
      <p><b>截面平面</b>:选轴向(x=/y=/z=)填位置(数值、pi、sqrt(2) 或参数表达式),点「加平面」
      → 画出截面及其与显式曲面的交线;最多 3 个,随保存/分享持久化。</p>`,
  },

  // ---------- 数据与拟合 ----------
  {
    id: 'data-import',
    category: '数据与拟合',
    title: '数据输入与 CSV 导入',
    keywords: '数据 csv 导入 列 表头 散点 拖入',
    html: `
      <p>「数据」页签文本框中粘贴数据:每行一个点,逗号/空格/制表符/分号分隔,可带表头;
      或点「导入 CSV」选文件,也可把 .csv 文件拖入窗口。</p>
      <p>点「解析为数据表」自动识别分隔符与表头,出现预览与「X 列 / Y 列」选择器;
      「画点」绘制散点(数据量大自动抽稀);上限约 1e6 单元格。</p>`,
  },
  {
    id: 'data-fit',
    category: '数据与拟合',
    title: '回归、非线性拟合与直方图',
    keywords: '回归 拟合 线性 二次 非线性 最小二乘 levenberg lm 直方图 r²',
    html: `
      <p>「线性回归 / 二次回归」:最小二乘,给出方程、系数与 R²,画拟合曲线。</p>
      <p>「非线性拟合」:自定义模型如 <code>a*sin(b*x+c)+d</code> —— x 为自变量,其余未知符号(1–8 个)
      为拟合参数(滑杆参数按当前值固定);Levenberg–Marquardt 数值求解,给出参数估计与残差。</p>
      <p>「直方图」:对 X 列原始数据画计数直方图;箱数 0 = 自动(Sturges 公式),上限 500。</p>`,
  },
  {
    id: 'data-digitize',
    category: '数据与拟合',
    title: '数字化仪(图片取点)与数值表格',
    keywords: '数字化 取点 底图 digitize 表格 数值表',
    html: `
      <p>数字化流程:导入底图(可调不透明度;仅本次会话有效)→ 调整视口使坐标轴读数与图片一致 →
      「数字化打点」逐点点击(上限 500 点,可撤销/清空,Esc 退出)→ 「导入数据面板」写入数据表,
      随后即可画点/回归/拟合。</p>
      <p>「数值表格」:选函数与起止、步长,生成 x → f(x) 表;「复制」得制表符文本,可直接粘到 Excel。</p>`,
  },

  // ---------- 导出与分享 ----------
  {
    id: 'export-image',
    category: '导出与分享',
    title: '导出 PNG / SVG / PDF / HTML / Python',
    keywords: '导出 图片 矢量 报告 脚本 export png svg pdf html python matplotlib 透明背景',
    html: `
      <ul>
        <li><b>PNG</b>(Ctrl+E):当前视图位图,3D 可选透明背景;</li>
        <li><b>SVG / PDF</b>:2D 视图矢量图(PDF 仅 2D),适合论文排版;</li>
        <li><b>HTML</b>:自包含网页报告(图像 + 公式 + 可恢复状态),同时复制 iframe 嵌入代码;</li>
        <li><b>Python</b>:生成可复现当前场景的 matplotlib 脚本。</li>
      </ul>
      <p>都在顶栏「导出 ▾」菜单(导出 PNG / 导出 SVG / 导出 PDF / 导出 HTML / 导出 Python);
      部分也在「文件」菜单。</p>`,
  },
  {
    id: 'export-anim-share',
    category: '导出与分享',
    title: '动画导出与分享(WebM / GIF / 帧序列 / 链接 / JSON)',
    keywords: '导出 动画 录制 webm gif 帧序列 分享 链接 保存 加载 json share record',
    html: `
      <p>动画三件套(需至少一个可变参数;帧数 1–120):录制 WebM(参数从最小扫到最大一次,
      环境不支持时按钮禁用)、导出帧序列(逐帧精细渲染逐张下载 PNG)、导出 GIF(循环,最长边 640px,20fps)。</p>
      <p>「分享链接」把全部状态编码进 URL(#s=…)并复制,打开链接即恢复;
      「保存 / 打开…」(Ctrl+S/O)为 JSON 工作区文件。空闲时状态也会自动保存到本地存储,下次启动恢复。</p>`,
  },

  // ---------- 快捷键 ----------
  {
    id: 'shortcuts',
    category: '快捷键',
    title: '快捷键一览',
    keywords: '快捷键 键盘 shortcut ctrl f1 delete esc 滚轮',
    html: `
      <ul>
        <li>Ctrl+Z 撤销 / Ctrl+Y(或 Ctrl+Shift+Z)重做;</li>
        <li>Ctrl+S 保存、Ctrl+O 打开、Ctrl+E 导出 PNG;</li>
        <li>Ctrl+K 命令搜索;F1 使用手册;F12 开发者工具;</li>
        <li>Delete 删除当前选中的函数(输入框内不拦截);</li>
        <li>Esc 退出当前模式(区域选择/数字化打点/命令面板/本手册);</li>
        <li>Shift+滚轮仅缩放 x 轴;Alt+滚轮仅缩放 y 轴;</li>
        <li>表达式框自动补全:↑↓ 选择,Enter/Tab 接受,Esc 关闭。</li>
      </ul>`,
  },

  // ---------- 常见问题 ----------
  {
    id: 'faq-cas',
    category: '常见问题',
    title: '「符号计算:不可用」怎么办',
    keywords: '符号计算 不可用 sympy python 分析 失败 超时 重试 重启',
    html: `
      <p>分析、CAS、精确追踪依赖内嵌 Python SymPy 进程。请确认:已安装 Python 3 且 <code>python</code>
      在 PATH 中(或用环境变量 <code>PYTHON</code> 指定解释器);已安装 sympy(<code>pip install sympy</code>);
      然后重启应用。</p>
      <p>绘图、滑杆、拟合、导出等功能不依赖符号计算,不受影响。
      「不可用」时状态栏右侧会出现「重试」按钮,点击即可尝试重启符号服务,无需重启应用。
      单个请求 15 秒超时;过于复杂的表达式会报「分析超时(表达式可能过于复杂),已重启符号服务」
      ——超时后符号服务会自动重启,稍后再试即可。</p>`,
  },
  {
    id: 'faq-slow',
    category: '常见问题',
    title: '启动慢 / 按钮慢',
    keywords: '启动慢 按钮慢 卡 便携版 安装版 杀毒 defender 排除 第一次 分析',
    html: `
      <p>打包产物默认只提供 NSIS 安装版,推荐使用:安装后直接从安装目录运行。
      便携版每次启动都把约 500 MB 自解压到临时目录(需数秒到数十秒),已不再默认构建,
      不建议日常使用(确有需求可按需构建)。首次启动慢多为杀毒软件实时扫描内嵌的符号引擎
      (数千个小文件),把安装目录加入 Windows Defender 排除列表后明显加快。</p>
      <p>首次点击「分析/CAS」需等待符号引擎加载,状态栏右侧实时显示
      「符号计算:启动中… → 就绪」,就绪后后续计算都很快;计算期间状态栏显示
      「符号计算中…」,发起按钮暂时禁用以防重复提交。重绘慢则检查顶栏「精度」滑杆是否过高。</p>`,
  },
  {
    id: 'faq-perf',
    category: '常见问题',
    title: '精度、性能与 GPU 回退',
    keywords: '精度 性能 卡 慢 gpu webgl 回退 粗糙',
    html: `
      <p>隐式曲线/曲面太糙或太卡:调顶栏「精度」滑杆(1–10,数值框可填任意 ≥1),越高越精细但越慢;
      日常 5–7,出图再调高。</p>
      <p>2D 隐式/不等式/复变优先走 WebGL2 GPU;GPU 不可用、表达式不支持、或带 {…} 定义域限制时
      自动回退 CPU 采样,功能一致仅略慢。3D 视图依赖 WebGL,软件渲染下也能工作(更慢)。</p>`,
  },
  {
    id: 'faq-limits',
    category: '常见问题',
    title: '内置限制一览',
    keywords: '限制 上限 帧 点 标记 撤销 文件夹 平面',
    html: `
      <ul>
        <li>帧序列/GIF 1–120 帧;GIF 最长边 640px、20fps;</li>
        <li>数字化取点上限 500;分析/工具标记超过 12 个时不显示文字标签;</li>
        <li>斜率场解曲线上限 30 条;3D 截面平面最多 3 个;文件夹最多 20 个;</li>
        <li>非线性拟合参数最多 8 个;CSV 约 1e6 单元格;直方图箱数上限 500;</li>
        <li>iter 迭代次数 1–1000;撤销栈 50 步;泰勒阶数 1–32。</li>
      </ul>`,
  },
  {
    id: 'faq-syntax',
    category: '常见问题',
    title: 'x**2 / ln(x) 会怎样?「未识别的符号」怎么办',
    keywords: '报错 乘方 对数 ln 参数 未识别 极坐标 theta 自动纠错',
    html: `
      <p><code>x**2</code>、<code>ln(x)</code> 不再报错:提交前的自动纠错会把 <code>**</code> 转为
      <code>^</code>、<code>ln(</code> 转为 <code>log(</code>,并在输入框下方提示(如「已自动将 ** 转为 ^」);
      完整转换列表见「输入语法 → 基本约定」。</p>
      <p><code>a*x</code> 报「未识别的符号: a」:<code>a</code> 需先在「参数与动画」面板声明为可变参数;
      报错会附带建议——可拆成已知符号拼接的(如 <code>xy</code>)提示是否想写 <code>x*y</code>,
      其余单字母提示去「参数与动画」添加。</p>
      <p>极坐标 <code>r=cos(3θ)</code> 里不能用 x;θ 也只能用于极坐标方程。
      更多见「输入语法 → 常见报错与注意事项」。</p>`,
  },
];

/**
 * 手册过滤与排名(纯函数;与 commands.js 的 filterCommands 同一思路):
 * 标题前缀匹配(0) > 标题包含(1) > 关键词或正文包含(2),正文为 html 去标签后的文本;
 * 同排名短标题在前,再按原顺序;空查询返回原序;大小写不敏感。
 * @param {Array} sections HELP_SECTIONS 或其子集
 * @param {string} query 查询串
 * @param {number} [limit=100] 最多返回条数
 */
export function filterHelp(sections, query, limit = 100) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return sections.slice(0, limit);
  const ranked = [];
  sections.forEach((sec, i) => {
    const title = String(sec.title || '').toLowerCase();
    const keywords = String(sec.keywords || '').toLowerCase();
    let rank = -1;
    if (title.startsWith(q)) rank = 0;
    else if (title.includes(q)) rank = 1;
    else {
      const body = String(sec.html || '').replace(/<[^>]+>/g, ' ').toLowerCase();
      if (keywords.includes(q) || body.includes(q)) rank = 2;
    }
    if (rank >= 0) ranked.push({ sec, rank, i });
  });
  ranked.sort((a, b) => a.rank - b.rank || a.sec.title.length - b.sec.title.length || a.i - b.i);
  return ranked.slice(0, limit).map((r) => r.sec);
}
