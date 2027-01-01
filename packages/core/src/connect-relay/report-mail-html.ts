type Language = 'de' | 'en'

const words = {
  de: {
    open: 'Bericht öffnen',
  },
  en: {
    open: 'Open report',
  },
} as const

export const escapeMail = (value: string) =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')

// Inline styles survive mail clients that strip style sheets.
const dark = `@media (prefers-color-scheme:dark){.bg{background:#10141e!important}.card{background:#191f29!important;
border-color:#2f3947!important}.fg{color:#ebeff5!important}.sub,.sub a{color:#a3adbd!important}
.btn{background:#4eddcd!important;border-color:#4eddcd!important;color:#0f2521!important}}
@media (max-width:480px){.pad{padding:28px 20px!important}.btn{display:block!important}}`
const font = "font-family:system-ui,-apple-system,'Segoe UI',Roboto,Arial,sans-serif;"
const text = (size: number, color: string, kind: string, content: string) =>
  `<p class="${kind}" style="margin:0 0 16px;${font}font-size:${size}px;line-height:1.5;color:${color}">${content}</p>`

export function reportHtml(language: Language, template: 'confirm' | 'report', lines: string[]) {
  const w = words[language]
  const [first = '', ...rest] = lines
  const title = first.replace('Crawl Foundry · ', '')
  // confirm: domain, host, detail, yes, url, no, url, block, url. report: url, host, stop, url, block, url.
  const [domain, asked, detail, yes] = template === 'confirm' ? rest.splice(0, 4) : []
  const url = rest.shift() ?? ''
  const host = asked ?? rest.shift() ?? ''
  const label = yes ?? w.open
  const links = []
  for (let at = 0; at + 1 < rest.length; at += 2)
    links.push(
      `<a href="${escapeMail(rest[at + 1]!)}" style="color:#5b6676">${escapeMail(rest[at]!)}</a>`,
    )
  return `<!doctype html><html lang="${language}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark">
<title>${escapeMail(title)}</title><style>${dark}</style></head>
<body class="bg" style="margin:0;padding:0;background:#f6f8fa">
<table role="presentation" class="bg" width="100%" cellpadding="0" cellspacing="0" style="background:#f6f8fa">
<tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px">
<tr><td class="card pad" style="padding:36px;background:#ffffff;border:1px solid #dce2ea;border-radius:14px">
<h1 class="fg" style="margin:0 0 12px;${font}font-size:22px;line-height:1.3;color:#171e30;overflow-wrap:anywhere">${escapeMail(title).replace('E-Mail', 'E&#8209;Mail')}</h1>
${domain ? text(16, '#171e30', 'fg', '<strong>' + escapeMail(domain) + '</strong><br><span class="sub" style="font-size:14px;color:#5b6676;overflow-wrap:anywhere">' + escapeMail(host) + '</span>') + text(16, '#5b6676', 'sub', escapeMail(detail ?? '')) : ''}
<p style="margin:${template === 'confirm' ? 24 : 20}px 0 ${template === 'confirm' ? 0 : 12}px"><a class="btn" href="${escapeMail(url)}" style="display:inline-block;padding:13px 24px;border:1px solid #067a70;border-radius:9px;background:#067a70;${font}font-size:16px;font-weight:600;line-height:1.3;text-align:center;text-decoration:none;color:#ffffff">${escapeMail(label)}</a></p>
${template === 'report' ? `<p class="sub" style="margin:0;${font}font-size:14px;line-height:1.5;color:#5b6676;overflow-wrap:anywhere">${escapeMail(host)}</p>` : ''}
</td></tr>
<tr><td class="sub" align="center" style="padding:18px 12px 0;${font}font-size:14px;line-height:1.9;color:#5b6676">${links.join('&nbsp;&nbsp;&nbsp; ')}<br>Crawl Foundry</td></tr>
</table></td></tr></table></body></html>`
}
