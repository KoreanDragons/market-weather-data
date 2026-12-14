# market-weather-data

간밤 미국장 지표로 다음 코스피 거래일의 방향을 가늠하는 규칙과, 그 결과를 JSON 파일로 만드는 스크립트다.
평일 아침과 장 마감 뒤에 GitHub Actions 가 돌아 `gh-pages` 브랜치의 `data/today.json` 을 고친다.
같은 실행에서 대형주(코스피 시가총액 상위 200, 코스닥 150)의 종가·지표와 종목마다 가장 같이 움직인 미국 지표를 `data/stocks.json`, `data/s/<종목코드>.json` 으로 만든다.

- 규칙: `src/lib/regime.ts`, `src/lib/forecast.ts`
- 계산: `data-pipeline/calc.ts`, `data-pipeline/pipeline.ts`
- 종목: `data-pipeline/stocks-calc.ts`, `data-pipeline/stocks.mjs`
- 실행: `node data-pipeline/build.mjs --out <폴더>`, `node data-pipeline/stocks.mjs --out <폴더>` (Node 24 이상, 설치할 패키지 없음)
- 테스트: `npm test`

과거 통계로 만든 값이고 투자 권유가 아니다. 시세는 공개된 일봉에서 등락률만 계산해 쓴다.
