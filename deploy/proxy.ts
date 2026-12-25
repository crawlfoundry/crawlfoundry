// Preserve the original Host, Origin and cookies for session-bound OAuth callbacks.
// The app validates its exact configured origin and never trusts an inbound visitor header.
export function proxyDefinition(
  mode: 'caddy' | 'nginx',
  origin: string,
  port: number,
  // false: the definition of an installation from before GitHub sign-ins.
  github = true,
) {
  const { hostname, protocol } = new URL(origin)
  if (mode === 'caddy') {
    const tls =
      protocol === 'https:' && ['localhost', '127.0.0.1'].includes(hostname) ? '  tls internal\n' : ''
    return {
      name: 'Caddyfile',
      mode: 0o444,
      content: `{
  admin off
  auto_https disable_redirects
  log default {
    exclude http.log.access http.log.error http.handlers.reverse_proxy
  }
}
${origin} {
${tls}  reverse_proxy app:3000 {
    header_up -X-Crawl-Visitor
    header_up X-Crawl-Address {remote_host}
    header_up -Forwarded
    flush_interval -1
  }
}
`,
    }
  }
  const upstream = `  proxy_pass http://127.0.0.1:${port};
  proxy_pass_request_headers on;
  proxy_set_header Host $http_host;
  proxy_set_header X-Forwarded-Proto $scheme;
  proxy_set_header X-Forwarded-Host $http_host;
  proxy_set_header Forwarded "";
  proxy_set_header X-Forwarded-For "";
  proxy_set_header X-Crawl-Visitor "";
  proxy_set_header X-Crawl-Address $remote_addr;
  proxy_http_version 1.1;
  proxy_set_header Connection "";
  proxy_redirect off;
  client_max_body_size 4m;
  proxy_request_buffering off;
  proxy_cache off;
  proxy_buffering off;
  proxy_read_timeout 100s;
`
  return {
    name: 'nginx-location.conf',
    mode: 0o600,
    content: `# Include inside the existing TLS server for ${hostname}
location = /api/v1/google/callback {
  access_log off;
  error_log /dev/null;
${upstream}}
${
  github
    ? `location ^~ /api/v1/github/ {
  access_log off;
  error_log /dev/null;
${upstream}}
`
    : ''
}location / {
${upstream}}
`,
  }
}
