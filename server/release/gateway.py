"""Use hosted sessions in the release while sharing all RPC constraints with server/web."""
from pathlib import Path
import sys

base = Path("server/web/Caddyfile").read_text()
base = base.replace("Referrer-Policy no-referrer", "Referrer-Policy strict-origin")
start = base.index("\thandle {\n\t\troute {")
end = base.index("\t\t\t@invalid", start)
base = base[:start] + """	@loginAssets path /css/style.css /img/logo/margin.png /assets/margin-*.png /assets/*.woff2 /assets/*.woff /assets/*.ttf
	handle @loginAssets {
		header Cache-Control "private, no-cache"
		file_server {
			precompressed gzip
		}
	}
	@portal path /team/*
	handle @portal {
		request_body {
			max_size 8192
		}
		reverse_proxy portal:8080 {
			header_up X-Margin-IP {remote_host}
		}
	}
	handle {
		route {
			request_header -X-Margin-Login
			request_header -X-Margin-Slot
			request_header -X-Margin-Desk
			forward_auth portal:8080 {
				uri /internal/check
				header_up -Upgrade
				header_up -Connection
				copy_headers X-Margin-Login X-Margin-Slot X-Margin-Desk
			}
			request_header -Cookie
			@documentsOnly expression `path('/api/service-desk/v1/*') && {http.request.header.X-Margin-Desk} != 'yes' && !(method('GET') && path('/api/service-desk/v1/common-space')) && !((method('POST') || method('PATCH')) && path('/api/service-desk/v1/common-spaces'))`
			respond @documentsOnly 403
""" + base[end:]
base = base.replace("worker-{http.auth.user.id}", "margin-vault-{http.request.header.X-Margin-Slot}")
base = base.replace("{http.auth.user.id}", "{http.request.header.X-Margin-Login}")
# Heart accepts grpc-web POST and WebSocket upgrades under the same origin policy.
base = base.replace("method POST\n\t\t\t\tpath /rpc/", "method POST GET\n\t\t\t\tpath /rpc/")
base = base.replace("connect-src 'self' https:", "connect-src 'self' https: wss://{host}")
base = base.replace("header_up Host 127.0.0.1:31008", """header_up Host 127.0.0.1:31008
					transport http {
						keepalive off
					}""")
assert base.count("margin-vault-") == 3 and "basic_auth" not in base
base = base.replace("			try_files {path} /index.html", """			@bundle path /js/* /assets/*
			handle @bundle {
				header Cache-Control "private, no-cache"
				file_server {
					precompressed gzip
				}
			}
			try_files {path} /index.html""")
Path(sys.argv[1]).write_text(base)
