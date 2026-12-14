#!/usr/bin/env bash
# live URL 점검 — GitHub Pages 반영 후 실행
BASE="https://jys5057-design.github.io/stock-calc"
for p in "/" "/index.html" "/privacy.html" "/ads.txt" "/robots.txt" "/sitemap.xml" "/og-image.png" "/404.html" "/no-such-page-xyz"; do
  code=$(curl -s -o /dev/null -w "%{http_code}" "$BASE$p")
  ctype=$(curl -s -o /dev/null -w "%{content_type}" "$BASE$p")
  echo "$code  $ctype  $BASE$p"
done
