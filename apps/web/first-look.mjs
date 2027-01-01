import { createHash } from 'node:crypto'

// The look of the last page stands before the first picture (shownTheme in src/language.ts). The
// browser draws nothing until the styles of the page are here, and this runs before them. Public
// links keep their light page. Without storage the device decides.
const script = `try{if(!/^\\/(r\\/|github\\/share$)/.test(location.pathname)){let t;try{t=localStorage.getItem('cf.look')??localStorage.getItem('cf.theme')}catch{}if(t==='dark'||(t!=='light'&&matchMedia('(prefers-color-scheme: dark)').matches))document.documentElement.dataset.theme='dark'}}catch{}`

// The Content-Security-Policy of the server refuses scripts inside the page, so this one is a
// file. Its name ends with a hash like every other (static.ts), so a browser keeps it.
export function firstLook() {
  const name = `assets/look-${createHash('sha256').update(script).digest('hex').slice(0, 8)}.js`
  let built = false
  return {
    name: 'first-look',
    configResolved({ command }) {
      built = command === 'build'
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: name, source: script })
    },
    transformIndexHtml: () => [
      {
        tag: 'script',
        ...(built ? { attrs: { src: '/' + name } } : { children: script }),
        injectTo: 'head-prepend',
      },
    ],
  }
}
