# market-weather-data

간밤 미국장 지표로 다음 코스피 거래일의 방향을 가늠하는 규칙과, 그 결과를 JSON 파일로 만드는 스크립트다.
평일 아침과 장 마감 뒤에 GitHub Actions 가 돌아 `gh-pages` 브랜치의 `data/today.json` 을 고친다.
같은 실행에서 코스피·코스닥 전 종목(ETF·ETN·리츠 제외)의 종가·차트·52주 범위·투자자별 순매수(네이버 증권), PER·PBR·배당·최근 공시(금융감독원 DART OpenAPI), 종목마다 가장 같이 움직인 미국 지표(Yahoo Finance)를 `data/stocks.json`, `data/s/<종목코드>.json` 으로 만든다.
일봉·재무·배당·공시는 Actions 캐시(`.stocks-cache`)에 쌓아 두고 바뀐 것만 받는다. DART 키는 저장소 비밀 값 `OPEN_DART_API_KEY` 로 넣는다.

- 규칙: `src/lib/regime.ts`, `src/lib/forecast.ts`
- 계산: `data-pipeline/calc.ts`, `data-pipeline/pipeline.ts`
- 종목: `data-pipeline/stocks-calc.ts`, `data-pipeline/dart-calc.ts`, `data-pipeline/stocks.mjs`(받기: `naver.mjs`, `dart.mjs`)
- 실행: `node data-pipeline/build.mjs --out <폴더>`, `OPEN_DART_API_KEY=... node data-pipeline/stocks.mjs --out <폴더> --cache <폴더>` (Node 24 이상, 설치할 패키지 없음)
- 테스트: `npm test`

과거 통계로 만든 값이고 투자 권유가 아니다. PER·PBR 은 지배기업 소유주 몫 최근 1년(4개 분기) 순이익과 자본으로 계산한다.
