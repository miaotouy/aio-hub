# 文本内容转换效果对照

日期：2026-12-01。配套结论见[调研文档](text-content-conversion-investigation.md)。

本页摘录直接调用仓库模块及 Rust 临时程序的输出。16 份内容样本均为自编，下列展示 11 份关键样本，另列现有导出和转换资格观察。省略的 5 份为字面标点、旧思考标签、围栏碰撞、不完整 HTML、MathML/SVG，其现象已写入主文档。

当前上下文使用生产 createSessionLoader，启用 HTML 转换并将最近保留条数设为 0；这是效果对照设置。Converter 单独调用接收 DOM body，完整蒸馏调用 Transformer 的通用默认流程，来源为 https://example.org/docs/page.html。JS 版本为 Turndown 7.2.4、jsdom 28.1.0、Defuddle 0.19.5。Rust 固定 htmd 0.7.0，两种模式均显式跳过 script/style。

局部替换原型仅验证源码范围保护方向：用现有 Tokenizer 定位 HTML，保留其余源码；它尚缺嵌套 Markdown 和块级分隔规则。这里的结果均为字符串检查，未开展外部阅读器视觉验收。

## 标题、段落与纯文本换行

输入：

```text
<h2>标题</h2><p>第一段 <strong>加粗</strong> 和 <em>强调</em>。</p><p>第二段<br>换行</p>
```

**当前上下文**

```text
## 标题

第一段 **加粗** 和 *强调*。

第二段
换行
[note: this message was converted from HTML to Markdown for context compression]
```

**蒸馏 Converter（Markdown）**

```text
## 标题

第一段 **加粗** 和 _强调_。

第二段
换行
```

**完整蒸馏流程（Markdown）**

```text
## 标题

第一段 **加粗** 和 _强调_ 。

第二段
换行
```

**Rust htmd Pure**

```text
## 标题

第一段 **加粗** 和 *强调*。

第二段
换行
```

**Rust htmd Faithful**

```text
## 标题

第一段 **加粗** 和 *强调*。

第二段<br>换行
```

**蒸馏 Converter（TXT）**

```text
标题第一段 加粗 和 强调。第二段换行
```

**局部替换原型**

```text
## 标题第一段 **加粗** 和 _强调_。第二段
换行
```

**富文本 AST 节点计数**

```json
{
  "generic_html": 6,
  "text": 8
}
```

## 简单表格与单元格换行

输入：

```text
<table><tr><th>名称</th><th>值</th></tr><tr><td>甲</td><td>a | b</td></tr><tr><td>乙</td><td><code>x_y</code><br>下一行</td></tr></table>
```

**当前上下文**

```text
名称

值

甲

a | b

乙

`x_y`
下一行
[note: this message was converted from HTML to Markdown for context compression]
```

**蒸馏 Converter（Markdown）**

```text
| 名称 | 值                |
| ---- | ----------------- |
| 甲   | a \| b            |
| 乙   | `x_y`  <br>下一行 |
```

**完整蒸馏流程（Markdown）**

```text
| 名称 | 值                |
| ---- | ----------------- |
| 甲   | a \| b            |
| 乙   | `x_y`  <br>下一行 |
```

**Rust htmd Pure**

```text
| 名称 | 值           |
| -- | ----------- |
| 甲  | a \| b      |
| 乙  | `x_y`   下一行 |
```

**Rust htmd Faithful**

```text
| 名称 | 值            |
| -- | ------------ |
| 甲  | a \| b       |
| 乙  | `x_y`<br>下一行 |
```

## 合并单元格的行列关系

输入：

```text
<table><tr><th colspan="2">季度</th></tr><tr><td rowspan="2">甲</td><td>10</td></tr><tr><td>20</td></tr></table>
```

**当前上下文**

```text
季度

甲

10

20
[note: this message was converted from HTML to Markdown for context compression]
```

**蒸馏 Converter（Markdown）**

```text
<table><tbody><tr><th colspan="2">季度</th></tr><tr><td rowspan="2">甲</td><td>10</td></tr><tr><td>20</td></tr></tbody></table>
```

**完整蒸馏流程（Markdown）**

```text
<table><tbody><tr><th colspan="2">季度</th></tr><tr><td rowspan="2">甲</td><td>10</td></tr><tr><td>20</td></tr></tbody></table>
```

**Rust htmd Pure**

```text
| 季度 |    |
| -- | -- |
| 甲  | 10 |
| 20 |    |
```

**Rust htmd Faithful**

```text
<table><tbody><tr><th colspan="2">季度</th></tr><tr><td rowspan="2">甲</td><td>10</td></tr><tr><td>20</td></tr></tbody></table>
```

## 外层 Markdown 与 HTML 混排

输入：

```text
# 原有标题

**保留粗体** [原链接](https://example.org/a_b)

<div><p>HTML <strong>粗体</strong></p></div>

- 原列表甲
- 原列表乙
```

**当前上下文**

```text
# 原有标题 **保留粗体** [原链接](https://example.org/a_b)

HTML **粗体**

- 原列表甲 - 原列表乙
[note: this message was converted from HTML to Markdown for context compression]
```

**蒸馏 Converter（Markdown）**

```text
\# 原有标题 \*\*保留粗体\*\* \[原链接\](https://example.org/a\_b)

HTML **粗体**

\- 原列表甲 - 原列表乙
```

**完整蒸馏流程（Markdown）**

```text
\# 原有标题 \*\*保留粗体\*\* \[原链接\](https://example.org/a\_b)

HTML **粗体**

\- 原列表甲 - 原列表乙
```

**Rust htmd Pure**

```text
\# 原有标题 \*\*保留粗体\*\* \[原链接\](https://example.org/a\_b)

HTML **粗体**

\- 原列表甲 - 原列表乙
```

**Rust htmd Faithful**

```text
\# 原有标题 \*\*保留粗体\*\* \[原链接\](https://example.org/a\_b)

<div><p>HTML <strong>粗体</strong></p></div>

\- 原列表甲 - 原列表乙
```

**局部替换原型**

```text
# 原有标题

**保留粗体** [原链接](https://example.org/a_b)

HTML **粗体**

- 原列表甲
- 原列表乙
```

**富文本 AST 节点计数**

```json
{
  "heading": 1,
  "text": 8,
  "paragraph": 3,
  "strong": 1,
  "link": 1,
  "generic_html": 3,
  "list": 1,
  "list_item": 2,
  "hard_break": 1
}
```

## 代码围栏里的 HTML 示例

输入：

````text
示例源码，请按原样保留：

```html
<div class="card"><strong>示例</strong></div>
```

正文 <b>加粗</b>
````

**当前上下文**

````text
示例源码，请按原样保留： ```html

**示例**

``` 正文 **加粗**
[note: this message was converted from HTML to Markdown for context compression]
````

**蒸馏 Converter（Markdown）**

```text
示例源码，请按原样保留： \`\`\`html

**示例**

\`\`\` 正文 **加粗**
```

**完整蒸馏流程（Markdown）**

```text
示例源码，请按原样保留： \`\`\`html

**示例**

\`\`\` 正文 **加粗**
```

**Rust htmd Pure**

```text
示例源码，请按原样保留： \`\`\`html

**示例**

\`\`\` 正文 **加粗**
```

**Rust htmd Faithful**

```text
示例源码，请按原样保留： \`\`\`html

<div class="card"><strong>示例</strong></div>

\`\`\` 正文 **加粗**
```

**局部替换原型**

````text
示例源码，请按原样保留：

```html
<div class="card"><strong>示例</strong></div>
```

正文 **加粗**
````

**富文本 AST 节点计数**

```json
{
  "paragraph": 2,
  "text": 3,
  "code_block": 1,
  "generic_html": 1
}
```

## 代码中的比较符号和标签字符串

输入：

````text
```js
if (a < b && c > d) console.log("<widget>原文</widget>");
```

<section>真实正文</section>
````

**当前上下文**

````text
```js if (a < b && c > d) console.log("原文"); ```

真实正文
[note: this message was converted from HTML to Markdown for context compression]
````

**蒸馏 Converter（Markdown）**

```text
\`\`\`js if (a < b && c > d) console.log("原文"); \`\`\`

真实正文
```

**完整蒸馏流程（Markdown）**

```text
\`\`\`js if (a < b && c > d) console.log(" 原文 "); \`\`\`

真实正文
```

**Rust htmd Pure**

```text
\`\`\`js if (a < b \&\& c > d) console.log("原文"); \`\`\`

真实正文
```

**Rust htmd Faithful**

```text
\`\`\`js if (a < b \&\& c > d) console.log("<widget>原文</widget>"); \`\`\`

<section>真实正文</section>
```

**局部替换原型**

````text
```js
if (a < b && c > d) console.log("<widget>原文</widget>");
```

真实正文
````

**富文本 AST 节点计数**

```json
{
  "code_block": 1,
  "generic_html": 1,
  "text": 1
}
```

## HTML 容器里面的 Markdown

输入：

```text
<div>

## 内部标题

**内部粗体**

- 内部甲
- 内部乙

</div>
```

**当前上下文**

```text
## 内部标题 **内部粗体** - 内部甲 - 内部乙
[note: this message was converted from HTML to Markdown for context compression]
```

**蒸馏 Converter（Markdown）**

```text
\## 内部标题 \*\*内部粗体\*\* - 内部甲 - 内部乙
```

**完整蒸馏流程（Markdown）**

```text
\## 内部标题 \*\*内部粗体\*\* - 内部甲 - 内部乙
```

**Rust htmd Pure**

```text
\## 内部标题 \*\*内部粗体\*\* - 内部甲 - 内部乙
```

**Rust htmd Faithful**

```text
<div>
&#10;## 内部标题
&#10;**内部粗体**
&#10;- 内部甲
- 内部乙
&#10;</div>
```

**局部替换原型**

```text
\## 内部标题 \*\*内部粗体\*\* - 内部甲 - 内部乙
```

**富文本 AST 节点计数**

```json
{
  "generic_html": 1,
  "heading": 1,
  "text": 4,
  "paragraph": 3,
  "strong": 1,
  "list": 1,
  "list_item": 2,
  "hard_break": 1
}
```

## 脚本与样式的清理前提

输入：

```text
<style>.card { color:red }</style><p>正文</p><script>const internal = "隐藏脚本";</script>
```

**当前上下文**

```text
.card { color:red }

正文

const internal = "隐藏脚本";
[note: this message was converted from HTML to Markdown for context compression]
```

**蒸馏 Converter（Markdown）**

```text
正文

const internal = "隐藏脚本";
```

**完整蒸馏流程（Markdown）**

```text
正文
```

**Rust htmd Pure**

```text
正文
```

**Rust htmd Faithful**

```text
正文
```

## 相对地址与懒加载图片

输入：

```text
<p><a href="../guide?q=1&amp;x=2">指南</a><img data-src="/lazy.png" alt="懒加载"><img src="./a.png" alt="图"></p>
```

**当前上下文**

```text
[指南](../guide?q=1&x=2)![图](./a.png)
[note: this message was converted from HTML to Markdown for context compression]
```

**蒸馏 Converter（Markdown）**

```text
[指南](../guide?q=1&x=2)![懒加载](/lazy.png)![图](./a.png)
```

**完整蒸馏流程（Markdown）**

```text
[指南](https://example.org/guide?q=1&x=2) ![懒加载](https://example.org/lazy.png) ![图](https://example.org/docs/a.png)
```

**Rust htmd Pure**

```text
[指南](../guide?q=1\&x=2)![图](./a.png)
```

**Rust htmd Faithful**

```text
[指南](../guide?q=1\&x=2)<img data-src="/lazy.png" alt="懒加载">![图](./a.png)
```

## 脚注锚点与完整提取流程

输入：

```text
<p>结论<a href="#fn1">[1]</a></p><p><a id="fn1"></a>脚注内容 <a href="#top">返回</a></p>
```

**当前上下文**

```text
结论[[1]](#fn1)

脚注内容 [返回](#top)
[note: this message was converted from HTML to Markdown for context compression]
```

**蒸馏 Converter（Markdown）**

```text
结论[\[1\]](#fn1)

<a id="fn1"></a>脚注内容 [返回](#top)
```

**完整蒸馏流程（Markdown）**

```text
结论 [\[1\]](#fn1)

脚注内容
```

**Rust htmd Pure**

```text
结论[\[1\]](#fn1)

脚注内容 [返回](#top)
```

**Rust htmd Faithful**

```text
结论[\[1\]](#fn1)

<a id="fn1"></a>脚注内容 [返回](#top)
```

## 折叠说明与媒体

输入：

```text
<details><summary>展开说明</summary><p>详细内容</p></details><audio controls src="/a.mp3">音频</audio><video src="/v.mp4">视频</video>
```

**当前上下文**

```text
展开说明

详细内容

音频

视频
[note: this message was converted from HTML to Markdown for context compression]
```

**蒸馏 Converter（Markdown）**

```text
展开说明

详细内容

音频

视频
```

**完整蒸馏流程（Markdown）**

```text
展开说明

详细内容
```

**Rust htmd Pure**

```text
展开说明

详细内容

音频视频
```

**Rust htmd Faithful**

```text
<details><summary>展开说明</summary><p>详细内容</p></details>

<audio controls="" src="/a.mp3">音频</audio><video src="/v.mp4">视频</video>
```

## 当前会话与分支导出

输入使用前面的简单表格。两个阅读导出函数都保留了原始 HTML。

**会话树状 Markdown**

```text
# 完整对话记录: 调研样本

导出时间：2026-12-01
会话创建：2026-12-01
最后更新：2026-12-01

---

**总消息数**: 1 条

---

- **助手** ()
  <table><tr><th>名称</th><th>值</th></tr><tr><td>甲</td><td>a | b</td></tr><tr><td>乙</td><td><code>x_y</code><br>下一行</td></tr></table>

```

**分支 Markdown**

```text
# 对话记录: 调研样本

导出时间：2026-12-01
消息统计：共 1 条消息

---

## 助手 ()

<table><tr><th>名称</th><th>值</th></tr><tr><td>甲</td><td>a | b</td></tr><tr><td>乙</td><td><code>x_y</code><br>下一行</td></tr></table>

---

```

## 网页正文选择

完整文章样本含导航、登录链接、article 正文、推荐侧栏与页脚。正文重复 12 段用于给正文提取器提供足够内容。以下完整保留输出。

**当前上下文**

```text
一篇文章

[首页导航](/home)[登录](/login)

# 一篇文章

这是正文内容，解释解析与转换的用途，正文段落需要保留。

这是正文内容，解释解析与转换的用途，正文段落需要保留。

这是正文内容，解释解析与转换的用途，正文段落需要保留。

这是正文内容，解释解析与转换的用途，正文段落需要保留。

这是正文内容，解释解析与转换的用途，正文段落需要保留。

这是正文内容，解释解析与转换的用途，正文段落需要保留。

这是正文内容，解释解析与转换的用途，正文段落需要保留。

这是正文内容，解释解析与转换的用途，正文段落需要保留。

这是正文内容，解释解析与转换的用途，正文段落需要保留。

这是正文内容，解释解析与转换的用途，正文段落需要保留。

这是正文内容，解释解析与转换的用途，正文段落需要保留。

这是正文内容，解释解析与转换的用途，正文段落需要保留。

广告推荐

版权与站点导航
[note: this message was converted from HTML to Markdown for context compression]
```

**完整蒸馏流程**

```text
这是正文内容，解释解析与转换的用途，正文段落需要保留。

这是正文内容，解释解析与转换的用途，正文段落需要保留。

这是正文内容，解释解析与转换的用途，正文段落需要保留。

这是正文内容，解释解析与转换的用途，正文段落需要保留。

这是正文内容，解释解析与转换的用途，正文段落需要保留。

这是正文内容，解释解析与转换的用途，正文段落需要保留。

这是正文内容，解释解析与转换的用途，正文段落需要保留。

这是正文内容，解释解析与转换的用途，正文段落需要保留。

这是正文内容，解释解析与转换的用途，正文段落需要保留。

这是正文内容，解释解析与转换的用途，正文段落需要保留。

这是正文内容，解释解析与转换的用途，正文段落需要保留。

这是正文内容，解释解析与转换的用途，正文段落需要保留。
```

## 独立 reasoning 的资格边界

给基础 HTML 样本增加独立 reasoning part 后，当前 session-loader 跳过整条 HTML 转换。该样本没有待继续回放思考的工具流程，最终上下文只保留正文；这里观察的是转换资格。

```text
<h2>标题</h2><p>第一段 <strong>加粗</strong> 和 <em>强调</em>。</p><p>第二段<br>换行</p>
```
