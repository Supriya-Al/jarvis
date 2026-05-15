require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const axios = require('axios');
const { platformSearchUrls, duckDuckGoSearch, geminiGroundingSearch } = require('../lib/rfq-search');
const { getGoogleSearchConfig } = require('../lib/search-env');

async function cse(q) {
  const { key, cx, configured } = getGoogleSearchConfig();
  if (!configured) return [];
  const { data } = await axios.get('https://www.googleapis.com/customsearch/v1', {
    params: { key, cx, q, num: 8 },
    timeout: 15000
  });
  return (data.items || []).map((it) => ({ title: it.title, link: it.link }));
}
const { expandFromPlatformSearchPages } = require('../lib/supplier-scrape');

async function main() {
  const intent = { product: 'water bottles', regions: ['India', 'China'] };
  const seeds = platformSearchUrls(intent).filter((s) => /indiamart|alibaba|made-in-china/i.test(s.link));
  console.log('CSE...');
  const cseItems = await cse('water bottles supplier indiamart alibaba');
  console.log('cse', cseItems.length, cseItems.slice(0, 3).map((x) => x.link));
  console.log('scrape...');
  const ex = await expandFromPlatformSearchPages(seeds, 24);
  console.log('scrape', ex.length, ex.slice(0, 3).map((x) => x.link));
  console.log('ddg...');
  const ddg = await duckDuckGoSearch('water bottles supplier site:dir.indiamart.com', 8);
  console.log('ddg', ddg.length, ddg.slice(0, 3).map((x) => x.link));
  if (process.env.GEMINI_API_KEY) {
    console.log('gemini...');
    const g = await geminiGroundingSearch('water bottles wholesale supplier indiamart company profile', 8);
    console.log('gemini', g.length, g.slice(0, 3).map((x) => x.link));
  }
}

main().catch(console.error);
