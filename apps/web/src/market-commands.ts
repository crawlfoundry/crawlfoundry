// What brings the service for SEO data up again, on the server.
const home = '--home "$HOME/crawl/instance"'
export const marketCommands = {
  stopped: 'node dist/cf.mjs start ' + home,
  missing: `printf '{"external":true}' | node dist/cf.mjs providers ` + home,
}
