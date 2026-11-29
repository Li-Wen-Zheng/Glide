# Literata（随包内嵌的西文正文字体）

设置里选「Literata（随包内置）」时，`src/renderer/src/lib/reader-fonts.ts` 用
`?inline` 把这里的 woff2 编成 data URL，再拼成 `@font-face` 注入书页 iframe；
不开网络也能用，且不受 iframe / `file://` 相对路径影响。

## 文件

| 文件 | 字节 | 内容 | 来源 URL |
| --- | ---: | --- | --- |
| `literata-latin-variable.woff2` | 38996 | 正常体，**可变字重 400–900**（fvar 轴 `wght` min=400 / default=400 / max=900） | https://fonts.gstatic.com/s/literata/v40/or3aQ6P12-iJxAIgLa78DkrbXsDgk0oVDaDPYLanFLHpPf2TbBG_df3-vbgKBM6YoggA-vpO-7c.woff2 |
| `literata-latin-400-italic.woff2` | 21148 | 斜体，静态 400 | https://fonts.gstatic.com/s/literata/v40/or3NQ6P12-iJxAIgLYT1PLs1Zd0nfUwAbeGVKoRYzNiCp1OUedn8_7XmTkiS.woff2 |
| `OFL.txt` | 4389 | SIL Open Font License 1.1（Literata 项目） | https://github.com/googlefonts/literata/blob/main/OFL.txt（实际下载走 jsDelivr 镜像，`raw.githubusercontent.com` 被重置） |

- SHA-256：`literata-latin-variable.woff2` = `FDE3D14F78C3431EE5E2F676A46DD18A1DD48EE4D0A71CC76C751F9E6F76F58E`；
  `literata-latin-400-italic.woff2` = `1E98BFBBB4EB8177B9C21B3FD526E1118C4835D21FF870C0D1C25B1EF4409FBA`；
  `OFL.txt` = `8742963604CD89DC81437811A850018FC03B2BFAD686D7422C8235967C87614E`
- 版本：Google Fonts `Literata v40`，`latin` 子集（只含西文，中文继续由中文栈渲染）。
- 请求方式：`https://fonts.googleapis.com/css2?family=Literata:ital,wght@0,400;0,600;1,400&display=swap`
  （Chrome UA）。返回 CSS 里 400 和 600 的 `latin` 块指向**同一个**可变字体文件，
  所以三个字重只需要两个文件：正常体一份（400/600/700 都是真实实例），斜体一份。

## 更新方法

```powershell
# 1. 取 Google Fonts 的 CSS，挑出 latin 子集的 woff2 URL
curl.exe -sSL -A "Mozilla/5.0 ... Chrome/131.0.0.0 ..." `
  "https://fonts.googleapis.com/css2?family=Literata:ital,wght@0,400;0,600;1,400&display=swap"
# 2. 下载替换上面两个文件；再用浏览器/格式工具确认文件头是 wOF2
# 3. OFL.txt 从 https://github.com/googlefonts/literata 仓库根目录取
```

字体许可为 SIL OFL 1.1，允许随应用分发；修改字体本身时须沿用 OFL（本目录只做原样分发）。
