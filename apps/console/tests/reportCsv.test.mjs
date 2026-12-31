import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
const code=ts.transpileModule(readFileSync(new URL('../src/reportCsv.ts',import.meta.url),'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2023,module:ts.ModuleKind.ESNext}}).outputText;
const {parsePayments,download}=await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'));
const header='Reference,Currency,Amount,Status\n';
test('Provider CSV accepts quoted references and decimal amounts without floating point drift',()=>{
 assert.deepEqual(parsePayments('\ufeff'+header+'"Bank, ""A""",LKR,10.29,paid'),[{reference:'Bank, "A"',currency:'LKR',amountMinor:1029,status:'paid'}]);
});
test('Invalid rows and over-limit uploads fail as a whole',()=>{
 for(const sample of ['x,,1,paid','a,LKR,-1,paid','a,USD,0.005,paid','a,LKR,1e2,paid','a,LKR,10,unknown','a,LKR,1,paid,extra','a,LKR,10,paid\n'.repeat(501)]){
   assert.throws(()=>parsePayments(header+sample));
 }
});
test('Downloads quote spreadsheet formulas and preserve negative monetary values',async()=>{
 const link={click(){}};
 globalThis.document={createElement:()=>link};
 try{
  download('sample',[[' =1+2','@test','-17.52','"quoted"']]);
  assert.equal(await (await fetch(link.href)).text(),'"\' =1+2","\'@test","-17.52","""quoted"""');
 }finally{delete globalThis.document;}
});
