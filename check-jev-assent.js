// Explicit live smoke check; no real conversation or stored facts are read.
// Supply DSH_JEV_TEST_OPTIONS as JSON {baseUrl,apiKey,model}. Not run by npm test.
import {evaluateIntent} from './evaluation/intent-zh.js';
import {createIntentRouter} from './intent-route.js';
let opts;
try {opts=JSON.parse(process.env.DSH_JEV_TEST_OPTIONS??'null');} catch {throw Error('Invalid DSH_JEV_TEST_OPTIONS JSON.');}
if(!opts?.apiKey||!opts.baseUrl||!opts.model)throw Error('Set DSH_JEV_TEST_OPTIONS with the chosen JEV route.');
const route=createIntentRouter({optionsFor:()=>({...opts,reserveReview:()=>true})});
const report=await evaluateIntent(route);
console.log(JSON.stringify(report,null,2));
process.exitCode=report.unavailable?2:report.passed===report.total?0:1;
