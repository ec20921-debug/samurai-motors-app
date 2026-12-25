const fs=require('fs'),vm=require('vm');let bad=0;const ok=(n,v)=>{console.log(v?'○':'✕',n);if(!v)bad++};
const src=fs.readFileSync(__dirname+'/../v7-operations/GameWeekly.gs','utf8'), dir=process.argv[2];
function run(times,files,o={}){const P=o.props||{},log=[];const D=Date;let cur;const f=n=>{const p=files+'/'+n,h=files&&fs.existsSync(p)&&!(o.hide||[]).includes(n);let g=h;return{hasNext:()=>g,next:()=>{g=false;return{getBlob:()=>({name:n,getDataAsString:()=>fs.readFileSync(p,'utf8')})}}}};
 class FD extends D{constructor(...a){a.length?super(...a):super(cur)}}
 const c={Date:FD,JSON,Number,String,Logger:{log(){}} ,BOT_TYPE:{INTERNAL:'internal'},getConfig:()=>({adminGroupId:-1,adminDailyReportThreadId:'9'}),getBotToken:()=>'T',sendMessage:(b,i,t,x)=>{log.push(['msg',t,x.message_thread_id]);return{ok:true}},DriveApp:{getFolderById:()=>({getFilesByName:f})},UrlFetchApp:{fetch:(u,x)=>{if(o.photoFail)throw new Error('x');log.push(['photo',x.payload.caption,x.payload.message_thread_id]);return{getContentText:()=>'{"ok":true}'}}},PropertiesService:{getScriptProperties:()=>({getProperty:k=>P[k]||null,setProperty:(k,v)=>{P[k]=v}})},
 Utilities:{formatDate:(d,z,p)=>{const j=new D(d.getTime()+9*36e5).toISOString();return p==='u'?String(new D(d.getTime()+9*36e5).getUTCDay()||7):p==='HH:mm'?j.slice(11,16):j.slice(0,10)}}};
 vm.createContext(c);vm.runInContext(src,c);for(const t of times){cur=new D(t+'+09:00').getTime();c.maybeSendGameWeekly_()}return{log,P}}
const all=[];for(let m=0;m<1440;m++)all.push('2026-12-28T'+String(m/60|0).padStart(2,'0')+':'+String(m%60).padStart(2,'0')+':20');
let r=run(all,dir+'/wk10');ok('月曜は1日で画像1回・文1回だけ',r.log.length===2&&r.log[0][0]==='photo'&&r.log[1][0]==='msg');ok('文は投稿文そのまま',r.log[1][1]===JSON.parse(fs.readFileSync(dir+'/wk10/2026-12-21.json')).post);ok('画像の説明は1024字まで',r.log[0][1].length<=1024);ok('日報トピック',r.log.every(x=>String(x[2])==='9'));
ok('ほかの曜日は送らない',['27','29','30','31'].every(d=>run(all.map(t=>t.replace('-28T','-'+d+'T')),dir+'/wk10').log.length===0));
ok('7:30 より前は送らない',run(all.slice(0,450),dir+'/wk10').log.length===0);
r=run(all,dir+'/none');ok('出来ていない時は 11:50 に1回だけ知らせる',r.log.length===1&&/まだ出来ていません/.test(r.log[0][1]));
r=run(all,dir+'/wk0');ok('誰もいない週はお休みを1回',r.log.length===1&&/お休み/.test(r.log[0][1]));
r=run(all.slice(0,700),dir+'/wk10',{hide:['2026-12-21.png']});ok('画像が届くまで待つ',r.log.length===0);
r=run(all,dir+'/wk10',{photoFail:1});ok('画像の失敗でも文は届く',r.log.length===2&&/送れませんでした/.test(r.log[0][1]));
ok('止める印',run(all,dir+'/wk10',{props:{GAME_WEEKLY_OFF:'1'}}).log.length===0);
console.log(bad?'不合格 '+bad:'合格');process.exit(bad?1:0)
