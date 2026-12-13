const { chromium } = require('playwright');
const fs = require('fs');
const assert = require('assert/strict');
const root = require('path').resolve(__dirname, '../MultiImageClient/Ui/wwwroot');
(async () => {
 const browser = await chromium.launch({headless:true});
 const page = await browser.newPage({viewport:{width:1280,height:1000}});
 let records = [], calls = [], hold = null, fail = false, historyLoads = 0, dropNextPoll = false;
 const fixture = fs.readFileSync(root+'/index.html','utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '') + `
 <script src="prompt-exchange-poller.js"></script><script src="prompt-rewrites.js"></script><script>
 const prompt = document.getElementById('prompt');
 document.getElementById('username-input').value = 'Alice';
 prompt.value = '  A botanical library inside a greenhouse.\\nKeep the books dry.  ';
 window.controls = createPromptRewrites({apiUrl:p=>p, promptBox:prompt,
 username:()=>document.getElementById('username-input').value,
 applyPrompt:(t,id)=>{prompt.value=t;window.appliedExchange=id;prompt.dispatchEvent(new Event('input'))}});
 controls.configure([{model:'gemini-4-neon',label:'Gemini 4 Neon',available:true},{model:'claude-opus-5-5',label:'Opus 5.5',available:true}]);
 </script>`;
 await page.route('https://rewrite.test/**', async route=> {
  const path = new URL(route.request().url()).pathname;
  if(path === '/') return route.fulfill({contentType:'text/html',body:fixture});
  if(path === '/api/prompt/advice/history') {
   historyLoads++;
   const q = new URL(route.request().url()).searchParams;
   const offset = q.get('beforeId') ? records.findIndex(x=>x.id===q.get('beforeId'))+1 : 0;
   return route.fulfill({json:{exchanges:records.slice(offset,offset+20)}});
  }
  if(path === '/api/prompt/advice') {
   const body=route.request().postData();
   const field=name=>new URLSearchParams(body).get(name);
   const model=field('model'), original=field('prompt'); calls.push(model);
   const id=String(records.length+1);
   if (model==='restore') {
    const source=records.find(x=>x.id===field('exchangeId'));
    const result=field('side')==='original' ? source.originalPrompt : source.resultPrompt;
    records.unshift({id, model, originalPrompt:original, resultPrompt:result, status:'succeeded',requestedAtUnixMs:Date.now(), instruction:'Restore.',rawResponse:'wire'});
    return route.fulfill({json:{status:'succeeded',replacement:result,model,originalPrompt:original,exchangeId:id}});
   }
   const record = {id, model, originalPrompt:original, resultPrompt:'', status:'pending', error:'', requestedAtUnixMs:Date.now(), instruction:'Expand the intent.', rawResponse:'wire'};
   records.unshift(record);
   const finish = () => {
    if (fail) {
     record.status = 'failed';
     record.error = 'Provider refused the rewrite.';
    } else {
     record.status = 'succeeded';
     record.resultPrompt = 'A sunlit botanical library fills a tall glass greenhouse.\n\nWarm oak shelves stand beneath a sealed glass canopy. Keep every book dry. '+model;
    }
   };
   if (hold) hold.then(finish); else finish();
   return route.fulfill({status:202,json:{status:'pending',model,originalPrompt:original,exchangeId:id}});
  }
  const exMatch = /^\/api\/prompt\/exchange\/([^/]+)$/.exec(path);
  if (exMatch) {
   if (dropNextPoll) { dropNextPoll = false; return route.abort('internetdisconnected'); }
   const rec = records.find(x=>x.id===exMatch[1]);
   if (!rec) return route.fulfill({status:404,json:{error:'not found'}});
   return route.fulfill({json:{exchangeId:rec.id,status:rec.status,model:rec.model,sourcePrompt:rec.originalPrompt,instruction:rec.instruction,resultPrompt:rec.resultPrompt,replacement:rec.resultPrompt,error:rec.error}});
  }
  const file=root+path;
  if(fs.existsSync(file) && fs.statSync(file).isFile()) return route.fulfill({path:file});
  return route.fulfill({status:404,body:''});
 });
 await page.goto('https://rewrite.test/');
 assert.deepEqual(await page.locator('[data-rewrite-model]').evaluateAll(b=>b.map(x=>[x.dataset.rewriteModel,x.textContent])),
  [['gemini-4-neon','flesh out · Gemini 4 Neon'],['claude-opus-5-5','flesh out · Opus 5.5']]);
 await page.getByRole('button',{name:'flesh out · Gemini 4 Neon',exact:true}).click();
 await page.waitForFunction(()=>document.getElementById('prompt-rewrite-status').textContent==='Expanded prompt applied.');
 assert((await page.locator('#prompt').inputValue()).includes('gemini-4-neon'));
 assert(await page.locator('#prompt-rewrite-history').isHidden());
 assert.equal(await page.locator('.prompt-rewrite-exchange').count(),0);
 assert.equal(historyLoads,0);
 assert.equal(await page.evaluate(()=>window.appliedExchange),'1');
 assert(await page.locator('#prompt').evaluate(e=>e.classList.contains('prompt-not-submitted')));
 await page.locator('#prompt-history-toggle').click();
 await page.waitForFunction(()=>document.querySelectorAll('.prompt-rewrite-exchange').length===1);
 assert.equal(await page.locator('.prompt-rewrite-exchange pre').first().textContent(),'  A botanical library inside a greenhouse.\nKeep the books dry.  ');
 assert.equal(await page.locator('section.prompt-not-submitted').count(),1);
 await page.evaluate(()=>controls.submitted(document.getElementById('prompt').value.trim(), controls.revision));
 assert(!(await page.locator('#prompt').evaluate(e=>e.classList.contains('prompt-not-submitted'))));
 assert.equal(await page.locator('section.prompt-not-submitted').count(),0);
 const acceptedRevision = await page.evaluate(()=>controls.revision);
 await page.locator('#prompt').fill('A newer draft');
 await page.evaluate(r=>controls.submitted('A newer draft',r),acceptedRevision);
 assert(await page.locator('#prompt').evaluate(e=>e.classList.contains('prompt-not-submitted')));
 await page.getByRole('button',{name:'flesh out · Opus 5.5',exact:true}).click();
 await page.waitForFunction(()=>document.querySelectorAll('.prompt-rewrite-exchange').length===2);
 await page.locator('.prompt-rewrite-exchange').last().getByRole('button',{name:'restore this version'}).first().click();
 await page.waitForFunction(()=>document.querySelectorAll('.prompt-rewrite-exchange').length===3);
 assert((await page.locator('#prompt').inputValue()).includes('A botanical library inside'));
 assert.equal(await page.evaluate(()=>window.appliedExchange),null);
 assert(records[0].originalPrompt.includes('claude-opus-5-5'));
 await page.locator('#prompt-history-toggle').click();
 assert(await page.locator('#prompt-rewrite-history').isHidden());
 const loadsWhileClosed = historyLoads;
 let release; hold=new Promise(resolve=>release=resolve);
 await page.getByRole('button',{name:'flesh out · Gemini 4 Neon',exact:true}).click();
 await page.waitForFunction(()=>document.getElementById('prompt-rewrite-status').textContent==='Gemini 4 Neon is expanding the prompt…');
 await page.locator('#prompt').fill('My edit during the request');
 release(); hold=null;
 await page.waitForFunction(()=>document.getElementById('prompt-rewrite-status').textContent.includes('changed during'));
 assert.equal(await page.locator('#prompt').inputValue(),'My edit during the request');
 fail=true;
 await page.getByRole('button',{name:'flesh out · Opus 5.5',exact:true}).click();
 await page.waitForFunction(()=>document.getElementById('prompt-rewrite-status').textContent.includes('refused'));
 assert.equal(await page.locator('#prompt').inputValue(),'My edit during the request');
 assert.equal(historyLoads,loadsWhileClosed);
 assert(await page.locator('#prompt-rewrite-history').isHidden());
 fail=false;
 dropNextPoll=true;
 await page.getByRole('button',{name:'flesh out · Gemini 4 Neon',exact:true}).click();
 await page.waitForFunction(()=>document.getElementById('prompt-rewrite-status').textContent==='Expanded prompt applied.');
 assert((await page.locator('#prompt').inputValue()).includes('gemini-4-neon'));
 for(let i=0;i<25;i++) records.push({...records[0],id:'old'+i});
 await page.locator('#prompt-history-toggle').click();
 await page.waitForFunction(()=>document.querySelectorAll('.prompt-rewrite-exchange').length===20);
 await page.getByRole('button',{name:'older changes',exact:true}).click();
 await page.waitForFunction(()=>document.querySelectorAll('.prompt-rewrite-exchange').length===11);
 await page.getByRole('button',{name:'newer changes',exact:true}).click();
 await page.waitForFunction(()=>document.querySelectorAll('.prompt-rewrite-exchange').length===20);
 await page.setViewportSize({width:390,height:844});
 assert(await page.locator('#prompt-rewrite-history').evaluate(e=>e.getBoundingClientRect().right <= innerWidth));
 assert(await page.locator('#prompt-tools').evaluate(e=>e.getBoundingClientRect().right <= innerWidth));
 await page.screenshot({path:'/tmp/prompt-rewrite-mobile.png'});
 await page.setViewportSize({width:1280,height:1000});
 await page.locator('#prompt-rewrite-history').scrollIntoViewIfNeeded();
 await page.screenshot({path:'/tmp/prompt-rewrite-desktop.png'});
 await page.locator('#settings-panel').evaluate(e=>{e.hidden=false});
 await page.locator('#username-input').fill('Bob');
 assert(await page.locator('#prompt-rewrite-history').isHidden());
 assert.equal(await page.locator('.prompt-rewrite-exchange').count(),0);
 assert.deepEqual([...new Set(calls)].sort(),['claude-opus-5-5','gemini-4-neon','restore']);
 console.log('PASS: in-place rewrite without opening history, undo identity, history only from its button, restore preservation, stale reply, failure, pagination, mobile control layout, identity clearing.');
 await browser.close();
})().catch(error=>{console.error(error);process.exit(1)});
