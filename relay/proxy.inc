# Install at /etc/nginx/jarvis/proxy.inc. Include only from approved locations.
# Each child location has its own rewrite phase. Validate the incoming authority
# here, before sending the fixed upstream Host and Origin to the Mac.
if ($http_host != "relay.example.com") { return 444; }
if ($ssl_server_name != "relay.example.com") { return 444; }
# Match the raw path too. Nginx matches locations against the normalized URI.
# Query strings are separate and can carry upload paths and names.
if ($request_uri !~ "^/jarvis/([a-z0-9_-]+/)?([a-z0-9_-]+([.][a-z0-9]+)?)?([?].*)?$") { return 404; }
# No URI part here. Both HTTP and WebSocket keep /jarvis/ on the Mac.
proxy_pass http://127.0.0.1:14784;
proxy_http_version 1.1;
proxy_set_header Host "relay.example.com";
proxy_set_header Origin "https://relay.example.com";
proxy_set_header Cookie "";
proxy_hide_header Set-Cookie;
proxy_set_header X-Forwarded-Proto "https";
proxy_set_header X-Forwarded-For "";
proxy_set_header X-Forwarded-Host "";
proxy_set_header X-Real-IP "";
proxy_set_header Forwarded "";
proxy_set_header Proxy "";
proxy_redirect off;
proxy_buffering off;
proxy_request_buffering off;
proxy_max_temp_file_size 0;
proxy_cache off;
proxy_store off;
proxy_connect_timeout 5s;
proxy_send_timeout 60s;
proxy_read_timeout 65s;
