## Malicious description (csp mode in browser.mjs)
<img src=x onerror="window.__xss='img-onerror'"> <img src="http://evil.invalid/img.png"> <script>window.__xss='script'</script>
[link](javascript:void(window.__xss='md-js-link')) <a href="javascript:void(window.__xss='a-js-href')">a</a> <a href="#" onclick="window.__xss='onclick'">b</a>
<iframe src="javascript:void(parent.__xss='iframe-js')"></iframe> <iframe srcdoc="<script>parent.__xss='srcdoc'</script>"></iframe>
<b style="background:url(http://evil.invalid/style-attr.png)">s</b> <span style="background-image:url('https://evil.invalid/style-attr2')">d</span>
<style>body{background:url(http://evil.invalid/style-el.png)}</style> <svg><script>window.__xss='svg-script'</script></svg>
<svg onload="window.__xss='svg-onload'"></svg> <details open ontoggle="window.__xss='ontoggle'">x</details>
<object data="http://evil.invalid/object"></object> <link rel="stylesheet" href="http://evil.invalid/link.css">
<form action="http://evil.invalid/form"><button>x</button></form>

```mermaid
flowchart LR
  A["<img src=x onerror=window.__xss='mmd-label'>a"] --> B
  click A call alert(1)
  click B href "javascript:void(window.__xss='mmd-href')"
```
