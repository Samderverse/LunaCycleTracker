'use strict';

const APP_VERSION = '3.1.0';
const DB_NAME = 'lunaDailyDB';
const STORE = 'appState';
const PERIOD_BLEEDING = ['light','medium','heavy'];
// Up to this many unlogged days inside a period are bridged, so one missed entry doesn't split it in two.
const MAX_PERIOD_GAP_DAYS = 2;
const UPDATE_NOTES = {
  '2.1.0': 'In-app reminders have been added for daily logging, cycle timing, backups, cycle summaries and personal symptom patterns.',
  '2.1.1': 'Fixes: light, medium and heavy bleeding now count as a period automatically, a missed day no longer splits a period in two, and backups save through the iPhone share sheet.',
  '3.0.0': 'A fresh look: your cycle comes first on Today, the daily log is shorter, the calendar shows upcoming periods and fertile days, and Insights highlights your usual range.',
  '3.1.0': 'Smarter estimates: predictions now follow your usual cycle length, notice when cycles get longer or shorter, and show a summary of your pattern. You can also log a period start in one tap and leave unusual cycles out.'
};
// How many recent cycles the estimate and summary look at.
const RECENT_CYCLES = 6;
const $ = (s, root=document) => root.querySelector(s);
const $$ = (s, root=document) => [...root.querySelectorAll(s)];
const todayISO = () => dateToISO(new Date());
const uid = () => crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`;

const defaultState = {
  version: APP_VERSION,
  onboardingComplete: false,
  settings: {
    recentPeriodStart: todayISO(), typicalCycleLength: 28, typicalPeriodLength: 5,
    theme: 'dark', showFertileWindow: false, showMoonPhase: true,
    trackSexualActivity: false, trackCervicalFluid: false, trackTests: false,
    privacyCurtain: true, lastBackupAt: null, inAppNotifications: true,
    reminderTypes: { checkin: true, fertile: true, backup: true, summary: true, insight: true }
  },
  logs: {}, periods: [], excludedCycleStarts: [], periodEnds: [],
  notifications: { dismissed: {}, seenCycleSummaries: [], lastSeenAppVersion: APP_VERSION, updatedFromVersion: null, celebratedFirstCycle: false }
};

let state = structuredClone(defaultState);
let route = 'today';
let calendarCursor = new Date(); calendarCursor.setDate(1);
let selectedCalendarDate = todayISO();
let db;
let storageMode = 'indexeddb';
let renderedOn = null;
let pendingBackup = null;
let suppressDayTap = false;

function openDB(){
  return new Promise((resolve,reject)=>{
    const req=indexedDB.open(DB_NAME,1);
    req.onupgradeneeded=()=>{ if(!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE); };
    req.onsuccess=()=>{db=req.result;resolve(db)}; req.onerror=()=>reject(req.error);
  });
}
function dbGet(){return new Promise((resolve,reject)=>{const tx=db.transaction(STORE,'readonly');const r=tx.objectStore(STORE).get('primary');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)})}
function dbPut(value){return new Promise((resolve,reject)=>{const tx=db.transaction(STORE,'readwrite');tx.objectStore(STORE).put(value,'primary');tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error)})}
async function saveState(){
  try{
    state.version=APP_VERSION;
    if(storageMode==='indexeddb') await dbPut(state);
    else localStorage.setItem(DB_NAME, JSON.stringify(state));
  }catch(e){toast('Could not save. Please create a backup.')}
}

function parseISO(s){const [y,m,d]=s.split('-').map(Number);return new Date(y,m-1,d)}
function dateToISO(d){const y=d.getFullYear(),m=String(d.getMonth()+1).padStart(2,'0'),day=String(d.getDate()).padStart(2,'0');return `${y}-${m}-${day}`}
function addDays(s,n){const d=parseISO(s);d.setDate(d.getDate()+n);return dateToISO(d)}
function daysBetween(a,b){return Math.round((parseISO(b)-parseISO(a))/86400000)}
function fmtDate(s, opts={day:'numeric',month:'long',year:'numeric'}){return parseISO(s).toLocaleDateString('en-GB',opts)}
function clamp(v,min,max){return Math.min(max,Math.max(min,v))}
function mean(arr){return arr.length?arr.reduce((a,b)=>a+b,0)/arr.length:0}

function rebuildPeriods(){
  const dates=Object.values(state.logs).filter(isPeriodLog).map(l=>l.date).sort();
  const periods=[]; let group=[];
  for(const date of dates){
    // A period marked as ended is never joined to later bleeding, even within the gap allowance.
    const ended=(state.periodEnds||[]).includes(group.at(-1));
    if(!group.length || (!ended&&daysBetween(group.at(-1),date)<=MAX_PERIOD_GAP_DAYS+1)) group.push(date);
    else {periods.push(group);group=[date]}
  }
  if(group.length) periods.push(group);
  state.periods=periods.map(g=>({
    id:`period-${g[0]}`,startDate:g[0],endDate:g.at(-1),
    status:(!(state.periodEnds||[]).includes(g.at(-1))&&daysBetween(g.at(-1),todayISO())<=MAX_PERIOD_GAP_DAYS+1)?'current':'complete',
    // A single day created by setup or by the settings start date only marks the start; its length is unknown.
    lengthKnown:!(g.length===1&&state.logs[g[0]]?.seed),
    excludedFromPredictions:state.excludedCycleStarts.includes(g[0])
  }));
}
function isPeriodLog(l){return Boolean(l&&l.countsAsPeriod&&PERIOD_BLEEDING.includes(l.bleeding))}
function seedPeriodLog(date){
  const now=new Date().toISOString();
  return {date,bleeding:'medium',countsAsPeriod:true,seed:true,symptoms:[],moods:[],energy:null,sleepHours:'',sleepQuality:'',medication:'',notes:'',createdAt:now,updatedAt:now};
}
function setRecentPeriodStart(date){
  const previous=state.settings.recentPeriodStart;
  state.settings.recentPeriodStart=date;
  if(!date||date===previous)return;
  // Remove the placeholder start created for the old date, if it was never edited into a real entry.
  if(previous&&state.logs[previous]?.seed)delete state.logs[previous];
  const existing=state.logs[date];
  if(!existing)state.logs[date]=seedPeriodLog(date);
  else if(!isPeriodLog(existing))state.logs[date]={...existing,bleeding:PERIOD_BLEEDING.includes(existing.bleeding)?existing.bleeding:'medium',countsAsPeriod:true,updatedAt:new Date().toISOString()};
  rebuildPeriods();
}
function compareVersions(a,b){
  const pa=String(a).split('.').map(n=>parseInt(n,10)||0),pb=String(b).split('.').map(n=>parseInt(n,10)||0);
  for(let i=0;i<3;i++){if((pa[i]||0)!==(pb[i]||0))return (pa[i]||0)-(pb[i]||0)}
  return 0;
}
function migrateState(fromVersion){
  if(!fromVersion||fromVersion==='unknown'||compareVersions(fromVersion,'2.1.1')<0){
    Object.values(state.logs||{}).forEach(l=>{
      // Before 2.1.1 the "count as period" box started unticked, so light/medium/heavy days were often saved without it.
      if(PERIOD_BLEEDING.includes(l.bleeding)&&!l.countsAsPeriod)l.countsAsPeriod=true;
      // Setup created a one-day placeholder log. Saved daily-log entries always include sexualActivity; that placeholder never did.
      if(isPeriodLog(l)&&!('sexualActivity' in l)&&!l.notes&&!(l.symptoms||[]).length)l.seed=true;
    });
  }
  rebuildPeriods();
  if(!fromVersion||fromVersion==='unknown'||compareVersions(fromVersion,'3.0.0')<0){
    // Anyone upgrading with a completed cycle already has one: don't greet them with a first-cycle celebration.
    state.notifications=state.notifications||{};
    if(cycleData().lengths.length)state.notifications.celebratedFirstCycle=true;
  }
}
function median(arr){const v=[...arr].sort((a,b)=>a-b),m=v.length>>1;return v.length%2?v[m]:(v[m-1]+v[m])/2}
function quantile(arr,q){const v=[...arr].sort((a,b)=>a-b),pos=(v.length-1)*q,lo=Math.floor(pos),hi=Math.ceil(pos);return v[lo]+(v[hi]-v[lo])*(pos-lo)}
// A steady run of longer or shorter cycles: the last four, each the same or further in one direction, moving at least 3 days.
function cycleTrend(vals){
  const last=vals.slice(-4);if(last.length<4)return null;
  const steps=last.slice(1).map((v,i)=>v-last[i]),change=last.at(-1)-last[0];
  if(steps.every(x=>x>=0)&&steps.filter(x=>x>0).length>=2&&change>=3)return {direction:'longer',from:last[0],to:last.at(-1),count:last.length};
  if(steps.every(x=>x<=0)&&steps.filter(x=>x<0).length>=2&&change<=-3)return {direction:'shorter',from:last[0],to:last.at(-1),count:last.length};
  return null;
}
function cycleData(){
  rebuildPeriods();
  const starts=state.periods.map(p=>p.startDate).sort();
  const cycles=[],lengths=[];
  for(let i=0;i<starts.length-1;i++){
    const length=daysBetween(starts[i],starts[i+1]);
    if(length<10||length>120)continue;
    const excluded=state.excludedCycleStarts.includes(starts[i]);
    cycles.push({start:starts[i],end:addDays(starts[i+1],-1),length,excluded});
    if(!excluded)lengths.push({start:starts[i],length});
  }
  const latestStart=starts.at(-1)||state.settings.recentPeriodStart;
  const setting=Number(state.settings.typicalCycleLength)||28;
  const vals=lengths.slice(-RECENT_CYCLES).map(x=>x.length);
  let predictedLength=setting,label='Initial estimate';
  if(vals.length){
    // The middle value of recent cycles, so one unusual month barely moves the estimate.
    const typical=median(vals);
    predictedLength=vals.length<3?setting*.25+typical*.75:typical;
    label=vals.length<3?'Early estimate':'Based on recent cycles';
  }
  const predicted=Math.round(predictedLength);
  const trend=cycleTrend(vals);
  // The likely range comes from how much recent cycles actually varied, at least a day either side of the estimate.
  let low=predicted-2,high=predicted+2;
  if(vals.length>=3){low=Math.floor(quantile(vals,.2));high=Math.ceil(quantile(vals,.8))}
  low=Math.min(low,predicted-1);high=Math.max(high,predicted+1);
  // A clear trend widens the range in that direction rather than guessing further ahead.
  if(trend?.direction==='longer')high=Math.max(high,trend.to+1);
  if(trend?.direction==='shorter')low=Math.min(low,trend.to-1);
  low=Math.max(low,predicted-10);high=Math.min(high,predicted+10);
  const allowance=Math.max(predicted-low,high-predicted);
  const predictedStart=addDays(latestStart,predicted);
  const cycleDay=Math.max(1,daysBetween(latestStart,todayISO())+1);
  const ovulation=addDays(predictedStart,-14);
  const period=state.periods.find(p=>todayISO()>=p.startDate&&todayISO()<=p.endDate);
  let phase='Follicular phase estimate';
  if(period) phase='Menstrual phase';
  else if(todayISO()>=addDays(ovulation,-2)&&todayISO()<=addDays(ovulation,1)) phase='Ovulation window estimate';
  else if(todayISO()>addDays(ovulation,1)) phase='Luteal phase estimate';
  return {starts,cycles,lengths,recentLengths:vals,latestStart,setting,predictedLength:predicted,predictedStart,rangeLow:low,rangeHigh:high,earliest:addDays(latestStart,low),latest:addDays(latestStart,high),allowance,trend,cycleDay,phase,label,ovulation};
}
// A plain description of recent cycles. Describes the records only.
function cycleSummary(c){
  const vals=c.recentLengths;if(vals.length<2)return null;
  const usualLow=Math.round(quantile(vals,.2)),usualHigh=Math.round(quantile(vals,.8));
  const min=Math.min(...vals),max=Math.max(...vals),spread=max-min;
  const consistency=spread<=2?'Very consistent':spread<=4?'Fairly consistent':spread<=7?'Varies a little':'Varies quite a bit';
  const usual=usualLow===usualHigh?`${usualLow} days`:`${usualLow}–${usualHigh} days`;
  const trendText=c.trend?`Your last ${c.trend.count} cycles have each been ${c.trend.direction==='longer'?'a little longer':'a little shorter'} (${c.trend.from} → ${c.trend.to} days).`:'';
  return {count:vals.length,usualLow,usualHigh,usual,min,max,spread,consistency,trendText};
}
// The estimated fertile window for this cycle, or for the next cycle once this one's has passed.
function fertileWindow(c,today=todayISO()){
  let ovulation=c.ovulation,next=false;
  if(today>addDays(ovulation,1)){ovulation=addDays(ovulation,c.predictedLength);next=true}
  return {start:addDays(ovulation,-5),end:addDays(ovulation,1),ovulation,next};
}
// Estimated starts and ovulation days for the next few cycles, for the calendar.
function projectedCycles(c,count=3){
  return Array.from({length:count},(_,i)=>{const start=addDays(c.predictedStart,i*c.predictedLength);return {start,ovulation:addDays(start,-14)}});
}
// Ring segments sized to this person's own period length and estimated ovulation, rather than fixed proportions.
function ringSegments(c,periodLength=averagePeriodLength()){
  const L=Math.max(1,c.predictedLength),pct=d=>Math.round(clamp(d/L*100,0,100)*10)/10;
  const ovDay=daysBetween(c.latestStart,c.ovulation);
  const menstrual=pct(periodLength),ovStart=Math.max(menstrual,pct(ovDay-2)),ovEnd=Math.max(ovStart,pct(ovDay+2));
  return {menstrual,ovStart,ovEnd};
}
function lastPeriod(){rebuildPeriods();return state.periods.at(-1)||null}
function sentenceCase(s){s=String(s||'');return s.charAt(0).toUpperCase()+s.slice(1)}
// A light tap on supported phones. Android uses the vibration API; iOS 18+ Safari ticks when a switch input is toggled.
let hapticLabel=null;
function haptic(){
  try{
    if(navigator.vibrate){navigator.vibrate(12);return}
    if(!hapticLabel){hapticLabel=document.createElement('label');hapticLabel.setAttribute('aria-hidden','true');hapticLabel.style.display='none';const input=document.createElement('input');input.type='checkbox';input.setAttribute('switch','');hapticLabel.append(input);document.body.append(hapticLabel)}
    hapticLabel.click();
  }catch(e){}
}

function toast(msg){const el=$('#toast');el.textContent=msg;el.classList.add('show');clearTimeout(el._t);el._t=setTimeout(()=>el.classList.remove('show'),2400)}
function setTheme(){document.body.classList.toggle('light',state.settings.theme==='light'||(state.settings.theme==='system'&&matchMedia('(prefers-color-scheme:light)').matches))}
function setHeader(){const titles={today:'Today',calendar:'Calendar',insights:'Insights',settings:'Settings'};$('#screenTitle').textContent=titles[route];const h=new Date().getHours();$('#greeting').textContent=h<12?'Good morning':h<18?'Good afternoon':'Good evening'}
function navigate(next){route=next;$$('.nav-item').forEach(b=>b.classList.toggle('active',b.dataset.route===route));setHeader();render();$('#mainContent').focus({preventScroll:true})}

function render(){
  renderedOn=todayISO();
  setTheme();
  if(!state.onboardingComplete){renderOnboarding();return}
  if(route==='today') renderToday();
  if(route==='calendar') renderCalendar();
  if(route==='insights') renderInsights();
  if(route==='settings') renderSettings();
}
function renderOnboarding(){
  $('#screenTitle').textContent='Welcome';$('.bottom-nav').style.display='none';$('#quickBackupBtn').style.visibility='hidden';
  $('#mainContent').innerHTML=$('#onboardingTemplate').innerHTML;
}
function installCard(){
  const standalone=matchMedia('(display-mode: standalone)').matches||navigator.standalone;
  return standalone?'':`<details class="install-banner"><summary><span aria-hidden="true">⊕</span><b>Add Luna Daily to your Home Screen</b><i>How</i></summary><p>Do this before entering real data. In Safari, tap Share, choose <b>Add to Home Screen</b>, turn on <b>Open as Web App</b>, then open Luna Daily from its icon.</p></details>`;
}
function renderToday(){
  $('.bottom-nav').style.display='grid';$('#quickBackupBtn').style.visibility='visible';
  const c=cycleData(), today=todayISO(), log=state.logs[today];
  const until=daysBetween(today,c.predictedStart);
  const inPeriod=c.phase.includes('Menstrual');
  const timing=until>=0?`${until} day${until===1?'':'s'} until the central estimate`:`${Math.abs(until)} day${Math.abs(until)===1?'':'s'} beyond the central estimate`;
  const statusPill=inPeriod?'':until<0?`<span class="status-pill period">${Math.abs(until)} day${Math.abs(until)===1?'':'s'} past estimate</span>`:until<=3?`<span class="status-pill period">Period due soon</span>`:'';
  const progress=clamp(((c.cycleDay-1)/Math.max(1,c.predictedLength))*100,0,100);
  const seg=ringSegments(c);
  const last=lastPeriod();
  const lastLength=last&&last.lengthKnown?daysBetween(last.startDate,last.endDate)+1:null;
  $('#mainContent').innerHTML=`
    ${installCard()}
    <section class="card hero-card">
      <div class="aurora aurora-one"></div><div class="aurora aurora-two"></div>
      <div class="pill-row"><span class="phase-pill">${c.phase}</span>${statusPill}</div>
      <div class="dashboard-columns hero-layout">
        <div class="hero-copy"><div class="big-number">Day ${c.cycleDay}</div><p class="muted">${timing}</p><button class="estimate-button" data-action="why-estimate"><b>Expected around ${fmtDate(c.predictedStart,{day:'numeric',month:'long'})}</b><span class="muted">Likely ${fmtDate(c.earliest,{day:'numeric',month:'short'})}–${fmtDate(c.latest,{day:'numeric',month:'short'})} · ${c.label}</span><span class="why-link">Why this date? ›</span></button></div>
        <div class="cycle-ring" style="--seg-m:${seg.menstrual}%;--seg-os:${seg.ovStart}%;--seg-oe:${seg.ovEnd}%;--marker-turn:${progress*3.6}deg" role="img" aria-label="Day ${c.cycleDay} of about ${c.predictedLength}"><span class="cycle-marker" aria-hidden="true"></span><div class="cycle-ring-inner"><b>${c.cycleDay}</b><span>of ~${c.predictedLength}</span></div></div>
      </div>
      <button class="primary-button" data-action="log-date" data-date="${today}">${log?'Edit today’s log':'Log today'}</button>
      ${quickLogRow(today,log)}
    </section>
    ${notificationCentre()}
    ${log?dailySummary(log):''}
    ${patternCard(c)}
    <div class="section-heading"><h2>Your cycle now</h2><p>Calendar estimate</p></div>
    ${phaseJourney(c)}
    <div class="grid-2">
      <div class="metric"><span class="muted">Last period</span><strong>${last?fmtDate(last.startDate,{day:'numeric',month:'short'}):'—'}</strong><small class="muted">${last?(lastLength?`${lastLength} day${lastLength===1?'':'s'}${last.status==='current'?' so far':''}`:'Length not logged'):'Not logged yet'}</small></div>
      <div class="metric"><span class="muted">Usual cycle</span><strong>${c.predictedLength} days</strong><small class="muted">Period ${averagePeriodLength()} days</small></div>
    </div>
    <div class="section-heading"><h2>About this phase</h2></div>
    <section class="card phase-guidance"><div class="phase-symbol">${phaseSymbol(c.phase)}</div><div><h3>${cleanPhaseName(c.phase)}</h3><p>${phaseGuidance(c.phase)}</p><p class="muted phase-note">General educational information only. The app estimates phases from dates and cannot confirm ovulation or hormone levels.</p></div></section>
    `;
}

function currentPeriod(){rebuildPeriods();const p=state.periods.at(-1);return p&&p.status==='current'?p:null}
// One-tap logging on Today: start a period, or record today's flow and mark the end while one is under way.
function quickLogRow(today,log){
  const current=currentPeriod();
  if(current){
    const flow=isPeriodLog(log)?log.bleeding:null;
    return `<div class="quick-log" role="group" aria-label="Quick period logging"><span class="quick-label">Today’s flow</span><div class="quick-chips">${PERIOD_BLEEDING.map(v=>`<button class="quick-chip ${flow===v?'on':''}" data-action="quick-flow" data-value="${v}" aria-pressed="${flow===v}">${sentenceCase(v)}</button>`).join('')}</div><button class="text-button quick-end" data-action="period-ended">Period has ended</button></div>`;
  }
  return `<div class="quick-log"><button class="secondary-button quick-start" data-action="period-started">● Period started today</button></div>`;
}
function patternCard(c){
  const sum=cycleSummary(c);
  if(!sum)return `<section class="card pattern-card"><p class="eyebrow">Your pattern</p><p class="muted">Once two full cycles are logged, you’ll see how long your cycles usually last and how much they vary.</p></section>`;
  return `<section class="card pattern-card"><p class="eyebrow">Your pattern · last ${sum.count} cycles</p><div class="pattern-main"><strong>Usually ${sum.usual}</strong><span class="consistency">${sum.consistency}</span></div><p class="muted">Ranged from ${sum.min} to ${sum.max} days.${sum.trendText?` ${sum.trendText}`:''}</p></section>`;
}
function whyEstimateModal(){
  const c=cycleData(),sum=cycleSummary(c),vals=c.recentLengths,excluded=c.cycles.filter(x=>x.excluded);
  const d=s=>fmtDate(s,{day:'numeric',month:'short'});
  const parts=[];
  if(!vals.length)parts.push(`No full cycles are logged yet, so the estimate uses the typical cycle length from Settings: <b>${c.setting} days</b> after your last period started on ${d(c.latestStart)}.`);
  else{
    parts.push(`Based on your last ${vals.length} cycle${vals.length===1?'':'s'}, oldest to newest:`);
    parts.push(`<div class="why-lengths">${vals.map(v=>`<span>${v}</span>`).join('')}</div>`);
    parts.push(vals.length<3
      ?`With fewer than 3 cycles, your typical length from Settings (${c.setting} days) is also counted. That gives <b>${c.predictedLength} days</b>.`
      :`The middle value is <b>${c.predictedLength} days</b>, so one unusual cycle barely changes it.`);
    parts.push(`That puts your next period around <b>${fmtDate(c.predictedStart,{day:'numeric',month:'long'})}</b>, ${c.predictedLength} days after your last period started on ${d(c.latestStart)}.`);
    parts.push(sum?`The likely range, ${d(c.earliest)}–${d(c.latest)}, reflects how much your cycles usually vary (${sum.usual}).`:`The likely range is ${d(c.earliest)}–${d(c.latest)} while there’s little history.`);
    if(c.trend)parts.push(`${sum.trendText} The range stretches ${c.trend.direction==='longer'?'later':'earlier'} to allow for that, rather than assuming it will continue.`);
  }
  if(excluded.length)parts.push(`Left out by you: ${excluded.map(x=>`${d(x.start)} (${x.length} days)`).join(', ')}.`);
  showModal(`<div class="modal-head"><div><p class="eyebrow">How it’s worked out</p><h2>Why this date?</h2></div><button class="close-button" data-action="close-modal" aria-label="Close">×</button></div>
    <div class="why-body">${parts.map(x=>x.startsWith('<div')?x:`<p>${x}</p>`).join('')}</div>
    <p class="muted why-note">This is a calendar estimate from your own records. It can’t confirm when a period or ovulation will happen.</p>
    ${c.cycles.length?'<button class="secondary-button" data-action="manage-cycles">Leave a cycle out</button>':''}`);
}
// Saves a day's log and handles everything that follows from it, for both the full form and quick logging.
async function saveLog(date,entry,{message='Entry saved'}={}){
  const cyclesBefore=cycleData().lengths.length;
  state.logs[date]=entry;
  // Bleeding logged just after a period marked as ended means it hadn't ended after all.
  if(isPeriodLog(entry))state.periodEnds=(state.periodEnds||[]).filter(e=>{const gap=daysBetween(e,date);return !(gap>0&&gap<=MAX_PERIOD_GAP_DAYS+1)});
  rebuildPeriods();
  state.notifications.dismissed[notificationKey('daily-checkin',date)]='forever';
  const firstCycle=cyclesBefore===0&&cycleData().lengths.length>0&&!state.notifications.celebratedFirstCycle;
  if(firstCycle)state.notifications.celebratedFirstCycle=true;
  await saveState();closeModal();render();haptic();
  if(firstCycle)celebrateFirstCycle();else toast(message);
}
function blankLog(date){return {date,bleeding:'none',countsAsPeriod:false,symptoms:[],moods:[],energy:null,sleepHours:'',sleepQuality:'',cervicalFluid:null,sexualActivity:[],pregnancyTest:null,ovulationTest:null,medication:'',notes:''}}
function withBleeding(date,bleeding){
  const now=new Date().toISOString(),existing=state.logs[date];
  return {...blankLog(date),...existing,date,bleeding,countsAsPeriod:true,seed:false,createdAt:existing?.createdAt||now,updatedAt:now};
}
function cleanPhaseName(phase){return phase.replace(' estimate','').replace(' window','')}
function phaseSymbol(phase){if(phase.includes('Menstrual'))return '●';if(phase.includes('Ovulation'))return '✦';if(phase.includes('Luteal'))return '◕';return '◒'}
function phaseJourney(c){
  const phases=[
    {key:'Menstrual',name:'Menstrual',detail:'Recorded bleeding days',symbol:'●'},
    {key:'Follicular',name:'Follicular',detail:'After the period',symbol:'◒'},
    {key:'Ovulation',name:'Ovulation',detail:`Estimated near ${fmtDate(fertileWindow(c).ovulation,{day:'numeric',month:'short'})}`,symbol:'✦'},
    {key:'Luteal',name:'Luteal',detail:'Before the next period',symbol:'◕'}
  ];
  return `<section class="card phase-journey"><div class="phase-track" aria-label="Estimated cycle phases">${phases.map((p,i)=>{const active=c.phase.includes(p.key);return `<div class="phase-step ${active?'active':''}"><div class="phase-dot"><span>${p.symbol}</span></div><b>${p.name}</b><small>${p.detail}</small></div>${i<phases.length-1?'<div class="phase-connector"></div>':''}`}).join('')}</div>${state.settings.showFertileWindow?(()=>{const fw=fertileWindow(c);return `<div class="fertile-note"><span>✦</span><p><b>${fw.next?'Next estimated fertile window':'Estimated fertile window'}</b><br><span class="muted">Approximately ${fmtDate(fw.start,{day:'numeric',month:'short'})}–${fmtDate(fw.end,{day:'numeric',month:'short'})}. This cannot confirm fertility and should not be used as contraception.</span></p></div>`})():''}</section>`
}

function dailySummary(log){
  const items=[];if(log.bleeding&&log.bleeding!=='none')items.push(['Bleeding',capitalize(log.bleeding)]);if(log.symptoms?.length)items.push(['Symptoms',log.symptoms.map(s=>sentenceCase(s.name)).join(', ')]);if(log.moods?.length)items.push(['Mood',log.moods.map(sentenceCase).join(', ')]);if(log.energy)items.push(['Energy',['','Very low','Low','Average','High','Very high'][log.energy]]);
  return `<div class="section-heading"><h2>Today</h2></div><section class="card summary-list">${items.length?items.map(([a,b])=>`<div class="summary-row"><span class="muted">${a}</span><b>${b}</b></div>`).join(''):'<p class="muted">A note was saved for today.</p>'}</section>`;
}
function phaseGuidance(phase){if(phase.includes('Menstrual'))return 'Energy and comfort can vary during bleeding days. Rest, hydration and the relief methods that usually work for you may be helpful.';if(phase.includes('Ovulation'))return 'This is a calendar-based phase estimate. Some people notice changes in discharge, energy or libido, but the app cannot confirm ovulation.';if(phase.includes('Luteal'))return 'Some people notice shifts in energy, appetite, sleep or mood later in the cycle. Patterns become clearer through regular logging.';return 'Energy and wellbeing may change throughout this part of the cycle. Logging only what feels useful is enough.'}
function notificationKey(type, context=''){return `${type}:${context}`}
function isNotificationDismissed(key){
  const until=state.notifications?.dismissed?.[key];
  if(!until)return false;
  if(until==='forever')return true;
  return todayISO()<=until;
}
// Compact reminder: one line with a single action. Informational notices (updates, summaries, patterns) keep their text.
const DETAILED_NOTICES=['update','summary','insight'];
function notificationCard(n){
  const primary=n.actions.find(a=>a.primary);
  const secondary=n.actions.find(a=>!a.primary);
  const close=n.dismissible?{action:'dismiss-notice',key:n.key,days:n.dismissDays,label:'Dismiss'}:secondary;
  const detailed=DETAILED_NOTICES.includes(n.type);
  const attrs=a=>`data-action="${a.action}" ${a.date?`data-date="${a.date}"`:''} ${a.key?`data-key="${escapeHTML(a.key)}"`:''} ${a.days!=null&&a.days!==''?`data-days="${a.days}"`:''}`;
  return `<article class="notice-card notice-${n.type} ${detailed?'notice-detailed':''}" data-notice-key="${escapeHTML(n.key)}">
    <div class="notice-icon" aria-hidden="true">${n.icon}</div>
    <div class="notice-copy"><p class="eyebrow">${n.eyebrow}</p><h3>${n.title}</h3>${detailed?`<p>${n.body}</p>`:''}${detailed&&n.meta?`<div class="notice-meta">${n.meta}</div>`:''}</div>
    <div class="notice-side">${primary?`<button class="pill-button" ${attrs(primary)}>${primary.label}</button>`:''}${close?`<button class="notice-dismiss" ${attrs(close)} aria-label="${escapeHTML(close.label)}" title="${escapeHTML(close.label)}">×</button>`:''}</div>
  </article>`;
}
function endCycleSummaryNotice(c){
  if(c.starts.length<2)return null;
  const currentStart=c.starts.at(-1), previousStart=c.starts.at(-2);
  if(daysBetween(currentStart,todayISO())>7)return null;
  if((state.notifications.seenCycleSummaries||[]).includes(currentStart))return null;
  const cycleLength=daysBetween(previousStart,currentStart);
  const previousPeriod=state.periods.find(p=>p.startDate===previousStart);
  const periodLength=previousPeriod?.lengthKnown?daysBetween(previousPeriod.startDate,previousPeriod.endDate)+1:null;
  const cycleLogs=Object.values(state.logs).filter(l=>l.date>=previousStart&&l.date<currentStart);
  const moods={};const symptoms={};
  cycleLogs.forEach(l=>{(l.moods||[]).forEach(x=>moods[x]=(moods[x]||0)+1);(l.symptoms||[]).forEach(x=>symptoms[x.name]=(symptoms[x.name]||0)+1)});
  const top=(obj)=>Object.entries(obj).sort((a,b)=>b[1]-a[1])[0]?.[0];
  const meta=[`Cycle length: <b>${cycleLength} days</b>`,periodLength?`Period length: <b>${periodLength} days</b>`:'',top(moods)?`Most logged mood: <b>${capitalize(top(moods))}</b>`:'',top(symptoms)?`Most logged symptom: <b>${capitalize(top(symptoms))}</b>`:''].filter(Boolean).join('<span>•</span>');
  const key=notificationKey('cycle-summary',currentStart);
  return {type:'summary',key,icon:'◔',eyebrow:'Cycle summary',title:'Your previous cycle is complete',body:'Here is a quick look at what you recorded before this period began.',meta,actions:[{label:'View insights',action:'view-insights',primary:true},{label:'Done',action:'mark-cycle-summary',key}],dismissible:false};
}
function symptomInsightNotice(c){
  if(c.starts.length<4)return null;
  const occurrences={};
  for(let i=1;i<c.starts.length;i++){
    const start=c.starts[i];
    const cycleId=start;
    for(let offset=1;offset<=3;offset++){
      const log=state.logs[addDays(start,-offset)];
      (log?.symptoms||[]).forEach(s=>{
        const k=s.name;occurrences[k]??=new Set();occurrences[k].add(cycleId);
      });
    }
  }
  const best=Object.entries(occurrences).map(([name,set])=>[name,set.size]).filter(([,count])=>count>=3).sort((a,b)=>b[1]-a[1])[0];
  if(!best)return null;
  const [name,count]=best,key=notificationKey('symptom-insight',`${name}-${count}`);
  if(isNotificationDismissed(key))return null;
  return {type:'insight',key,icon:'⌁',eyebrow:'Pattern noticed',title:`${capitalize(name)} often appears before your period`,body:`You logged this symptom during the 1–3 days before ${count} recent periods. This describes your records only and does not establish a medical cause.`,actions:[{label:'View insights',action:'view-insights',primary:true}],dismissible:true,dismissDays:'forever'};
}
function reminderOn(type){return state.settings.reminderTypes?.[type]!==false}
function buildNotifications(){
  if(!state.settings.inAppNotifications)return [];
  const c=cycleData(),today=todayISO(),notices=[];
  if(state.notifications.updatedFromVersion&&state.notifications.lastSeenAppVersion!==APP_VERSION){
    const key=notificationKey('app-update',APP_VERSION);
    notices.push({type:'update',key,icon:'✦',eyebrow:'App updated',title:`Luna Daily ${APP_VERSION} is ready`,body:UPDATE_NOTES[APP_VERSION]||'This version includes improvements and fixes.',actions:[{label:'Got it',action:'ack-update',key,primary:true}],dismissible:false});
  }
  if(!state.logs[today]&&reminderOn('checkin')){
    const key=notificationKey('daily-checkin',today);
    if(!isNotificationDismissed(key))notices.push({type:'checkin',key,icon:'☾',eyebrow:'Daily check-in',title:'How are you feeling today?',body:'A quick entry helps keep your cycle history and personal patterns up to date.',actions:[{label:'Log today',action:'log-date',date:today,primary:true},{label:'Remind me later',action:'dismiss-notice',key}],dismissible:false});
  }
  const dueIn=daysBetween(today,c.predictedStart);
  if(dueIn>=0&&dueIn<=3&&!state.periods.some(p=>today>=p.startDate&&today<=p.endDate)){
    const key=notificationKey('period-due',c.predictedStart);
    if(!isNotificationDismissed(key))notices.push({type:'period',key,icon:'●',eyebrow:'Period estimate',title:dueIn===0?'Your period is estimated around today':`Your period may begin in ${dueIn} day${dueIn===1?'':'s'}`,body:`The current likely range is ${fmtDate(c.earliest,{day:'numeric',month:'short'})}–${fmtDate(c.latest,{day:'numeric',month:'short'})}. Predictions are estimates and may shift as you add data.`,actions:[{label:'Open calendar',action:'view-calendar',primary:true}],dismissible:true,dismissDays:3});
  }
  const fertileStart=addDays(c.ovulation,-5),fertileEnd=addDays(c.ovulation,1);
  if(state.settings.showFertileWindow&&reminderOn('fertile')&&today>=fertileStart&&today<=fertileEnd){
    const key=notificationKey('fertile-window',c.ovulation);
    if(!isNotificationDismissed(key))notices.push({type:'fertile',key,icon:'✦',eyebrow:'Fertile-window estimate',title:'You are within the estimated fertile window',body:`Ovulation is currently estimated near ${fmtDate(c.ovulation,{weekday:'long',day:'numeric',month:'short'})}. Calendar estimates cannot confirm fertility and should not be used as contraception.`,actions:[{label:'View cycle',action:'scroll-cycle',primary:true}],dismissible:true,dismissDays:7});
  }
  const backupAge=state.settings.lastBackupAt?daysBetween(state.settings.lastBackupAt.slice(0,10),today):null;
  if((backupAge===null||backupAge>=30)&&reminderOn('backup')){
    const bucket=backupAge===null?'first':Math.floor(backupAge/7);
    const key=notificationKey('backup',bucket);
    if(!isNotificationDismissed(key))notices.push({type:'backup',key,icon:'⇩',eyebrow:'Protect your history',title:backupAge===null?'Create your first backup':`Your last backup was ${backupAge} days ago`,body:'An encrypted backup can protect your entries if browser or app data is removed.',actions:[{label:'Create backup',action:'export-backup',primary:true},{label:'Remind me next week',action:'dismiss-notice',key,days:7}],dismissible:false});
  }
  const summary=reminderOn('summary')&&endCycleSummaryNotice(c);if(summary)notices.push(summary);
  const insight=reminderOn('insight')&&symptomInsightNotice(c);if(insight)notices.push(insight);
  return notices;
}
function notificationCentre(){
  // The period estimate is shown in the main card, so it isn't repeated as a reminder on Today.
  const notices=buildNotifications().filter(n=>n.type!=='period');if(!notices.length)return '';
  return `<section class="notice-centre" aria-label="Reminders"><div class="notice-stack">${notices.map(notificationCard).join('')}</div></section>`;
}
function averagePeriodLength(){rebuildPeriods();const complete=state.periods.filter(p=>p.status==='complete'&&p.lengthKnown);return complete.length?Math.round(mean(complete.map(p=>daysBetween(p.startDate,p.endDate)+1))):state.settings.typicalPeriodLength}

function changeMonth(step){
  calendarCursor=new Date(calendarCursor.getFullYear(),calendarCursor.getMonth()+step,1);
  renderCalendar();
  const grid=$('.calendar-grid');if(grid){grid.classList.add(step>0?'slide-next':'slide-prev')}
}
function calendarMarks(){
  const c=cycleData(),periodDays=averagePeriodLength(),cycles=projectedCycles(c,3);
  const showFertile=state.settings.showFertileWindow;
  return {c,
    isPredicted:iso=>cycles.some(p=>iso>=p.start&&iso<addDays(p.start,periodDays)),
    // Fertile shading only from the current cycle onwards; past estimates aren't useful.
    ovulations:[c.ovulation,...cycles.slice(1).map(p=>p.ovulation)],
    isFertile:iso=>showFertile&&iso>=c.latestStart&&[c.ovulation,...cycles.slice(1).map(p=>p.ovulation)].some(o=>iso>=addDays(o,-5)&&iso<=addDays(o,1))};
}
function renderCalendar(){
  const y=calendarCursor.getFullYear(),m=calendarCursor.getMonth();const first=new Date(y,m,1);const gridStart=new Date(y,m,1-((first.getDay()+6)%7));
  const marks=calendarMarks(),today=todayISO(),ovulations=marks.ovulations;
  let days='';
  for(let i=0;i<42;i++){
    const d=new Date(gridStart);d.setDate(gridStart.getDate()+i);const iso=dateToISO(d);const log=state.logs[iso];
    const confirmed=state.periods.some(p=>iso>=p.startDate&&iso<=p.endDate);
    const predicted=!confirmed&&marks.isPredicted(iso);
    const fertile=!confirmed&&marks.isFertile(iso);
    const ovulation=fertile&&ovulations.includes(iso);
    const labels=[fmtDate(iso),iso===today&&'today',confirmed&&'period logged',predicted&&'predicted period',ovulation?'estimated ovulation':fertile&&'estimated fertile window',log&&'entry saved'].filter(Boolean).join(', ');
    days+=`<button class="day ${d.getMonth()!==m?'other':''} ${iso===today?'today':''} ${confirmed?'period':''} ${predicted?'predicted':''} ${fertile?'fertile':''} ${ovulation?'ovulation':''} ${log?'has-log':''} ${iso===selectedCalendarDate?'selected':''}" data-action="select-day" data-date="${iso}" aria-label="${labels}" ${iso===selectedCalendarDate?'aria-current="date"':''}>${d.getDate()}</button>`;
  }
  const selected=state.logs[selectedCalendarDate];
  const isCurrentMonth=y===new Date().getFullYear()&&m===new Date().getMonth();
  $('#mainContent').innerHTML=`<section class="card calendar-card"><div class="calendar-head"><button data-action="month-prev" aria-label="Previous month">‹</button><div class="calendar-title"><h2>${calendarCursor.toLocaleDateString('en-GB',{month:'long',year:'numeric'})}</h2>${isCurrentMonth?'<span class="muted">Swipe to change month</span>':'<button class="text-button" data-action="calendar-today">Back to today</button>'}</div><button data-action="month-next" aria-label="Next month">›</button></div><div class="calendar-grid">${['Mon','Tue','Wed','Thu','Fri','Sat','Sun'].map(x=>`<div class="weekday" aria-hidden="true">${x}</div>`).join('')}${days}</div><div class="calendar-legend"><span><i class="legend-dot confirmed"></i>Period</span><span><i class="legend-dot predicted"></i>Predicted</span>${state.settings.showFertileWindow?'<span><i class="legend-dot fertile"></i>Fertile estimate</span><span><i class="legend-star">✦</i>Ovulation estimate</span>':''}<span><i class="legend-entry"></i>Entry</span></div></section><section class="card"><p class="eyebrow">${fmtDate(selectedCalendarDate,{weekday:'long',day:'numeric',month:'long'})}</p>${selected?dailySummary(selected).replace('<section class="card summary-list">','<div class="summary-list">').replace('</section>','</div>').replace(/<div class="section-heading">.*?<\/div>/,''):'<p class="muted">Nothing logged for this day.</p>'}<button class="primary-button" data-action="log-date" data-date="${selectedCalendarDate}">${selected?'Edit entry':'Log this day'}</button></section>`;
}

function renderInsights(){
  const c=cycleData();const vals=c.lengths.slice(-6);
  const sum=cycleSummary(c);
  // The band shows how long cycles have usually lasted, not the prediction margin.
  const lo=sum?sum.usualLow:c.rangeLow,hi=sum?sum.usualHigh:c.rangeHigh,plot=120;
  // A zoomed-in scale shows a few days' difference clearly. Dots rather than bars, so it doesn't imply a zero baseline.
  const floor=Math.min(lo,...vals.map(x=>x.length))-3,ceil=Math.max(hi,...vals.map(x=>x.length))+3;
  const y=v=>Math.round((v-floor)/(ceil-floor)*plot);
  const chart=vals.length?`<div class="dot-chart" style="--plot:${plot}px">
      <div class="dot-plot"><div class="usual-band" style="bottom:${y(lo-.5)}px;height:${y(hi+.5)-y(lo-.5)}px" aria-hidden="true"></div>
        ${vals.map(x=>{const unusual=x.length<=lo-2||x.length>=hi+2;return `<button class="dot-col" data-action="open-month" data-date="${x.start}" aria-label="Cycle starting ${fmtDate(x.start)}: ${x.length} days${unusual?', outside your usual range':''}. Open in calendar"><span class="dot ${unusual?'unusual':''}" style="bottom:${y(x.length)}px"><b>${x.length}</b></span></button>`}).join('')}
      </div>
      <div class="bar-dates">${vals.map(x=>`<small>${fmtDate(x.start,{day:'numeric',month:'short'})}</small>`).join('')}</div>
    </div>
    <p class="chart-note"><i class="band-key"></i>Usually ${lo===hi?`${lo}`:`${lo}–${hi}`} days. Tap a cycle to see it on the calendar.</p>`:`<div class="empty">Cycle charts will appear after two period start dates have been logged.</div>`;
  const symptoms=symptomCounts().slice(0,6),topCount=symptoms[0]?.[1]||1;
  const avg=c.lengths.length?Math.round(mean(c.lengths.map(x=>x.length))):null;
  const cycleRows=c.cycles.slice(-12).reverse().map(x=>`<div class="cycle-row ${x.excluded?'excluded':''}"><div><b>${fmtDate(x.start,{day:'numeric',month:'short'})} – ${fmtDate(x.end,{day:'numeric',month:'short',year:x.start.slice(0,4)!==todayISO().slice(0,4)?'numeric':undefined})}</b><small>${x.length} days${x.excluded?' · left out of estimates':''}</small></div><button class="toggle ${x.excluded?'':'on'}" data-action="toggle-exclude" data-date="${x.start}" role="switch" aria-checked="${!x.excluded}" aria-label="Include the cycle starting ${fmtDate(x.start)} in estimates"></button></div>`).join('');
  $('#mainContent').innerHTML=`${patternCard(c).replace('pattern-card','pattern-card pattern-insights')}<div class="grid-2"><div class="metric"><span class="muted">Average cycle</span><strong>${avg??'—'}</strong><small class="muted">${avg?'days':'Needs two periods'}</small></div><div class="metric"><span class="muted">Completed cycles</span><strong>${c.lengths.length}</strong><small class="muted">${c.label}</small></div><div class="metric"><span class="muted">Shortest</span><strong>${c.lengths.length?Math.min(...c.lengths.map(x=>x.length)):'—'}</strong><small class="muted">days</small></div><div class="metric"><span class="muted">Longest</span><strong>${c.lengths.length?Math.max(...c.lengths.map(x=>x.length)):'—'}</strong><small class="muted">days</small></div></div>
  <div class="section-heading"><h2>Recent cycle lengths</h2></div><section class="card">${chart}</section>
  <div class="section-heading" id="cycleList"><h2>Your cycles</h2><p>Included in estimates</p></div><section class="card">${cycleRows?`<div class="cycle-list">${cycleRows}</div><p class="muted cycle-note">Turn off a cycle that wasn’t typical for you, for example after illness, travel or a change in medication. It stays in your history.</p>`:'<div class="empty">Your completed cycles will be listed here.</div>'}</section>
  <div class="section-heading"><h2>Commonly logged</h2><p>All time</p></div><section class="card">${symptoms.length?`<div class="symptom-bars">${symptoms.map(([name,count])=>`<div class="symptom-row"><span>${sentenceCase(name)}</span><b>${count} day${count===1?'':'s'}</b><i style="--w:${Math.round(count/topCount*100)}%"></i></div>`).join('')}</div>`:'<div class="empty">Symptom patterns will appear as you add daily entries.</div>'}</section>
  <section class="card warning">Insights describe your own records only. They do not diagnose a condition or prove a hormonal cause.</section>`;
}
function symptomCounts(){const counts={};Object.values(state.logs).forEach(l=>(l.symptoms||[]).forEach(s=>counts[s.name]=(counts[s.name]||0)+1));return Object.entries(counts).sort((a,b)=>b[1]-a[1])}

function renderSettings(){
  $('#mainContent').innerHTML=`
  <div class="settings-group"><h3>Cycle setup</h3><section class="card"><div class="settings-row"><div><span>Typical cycle length</span><small>Used until enough history exists</small></div><b>${state.settings.typicalCycleLength} days</b></div><div class="settings-row"><div><span>Typical period length</span></div><b>${state.settings.typicalPeriodLength} days</b></div><button class="secondary-button" data-action="edit-cycle-settings" style="margin-top:14px">Edit cycle settings</button></section></div>
  <div class="settings-group"><h3>Tracking</h3><section class="card">${toggleRow('Show fertile-window estimate','showFertileWindow')}${toggleRow('Track sexual activity','trackSexualActivity')}${toggleRow('Track cervical fluid','trackCervicalFluid')}${toggleRow('Track pregnancy and ovulation tests','trackTests')}</section></div>
  <div class="settings-group"><h3>Reminders</h3><section class="card">${toggleRow('Show smart in-app reminders','inAppNotifications')}${state.settings.inAppNotifications?`<div class="sub-toggles">${[['checkin','Daily check-in'],state.settings.showFertileWindow&&['fertile','Fertile-window estimate'],['backup','Backup reminders'],['summary','End-of-cycle summaries'],['insight','Symptom patterns']].filter(Boolean).map(([k,label])=>`<div class="toggle-row"><span>${label}</span><button class="toggle ${reminderOn(k)?'on':''}" data-action="toggle-reminder" data-key="${k}" role="switch" aria-checked="${reminderOn(k)}" aria-label="${label}"></button></div>`).join('')}</div>`:''}<p class="muted" style="font-size:12px;margin:12px 0 0">Reminders appear only when Luna Daily is opened. They are calculated privately on this device.</p></section></div>
  <div class="settings-group"><h3>Appearance & privacy</h3><section class="card"><div class="settings-row"><div><span>Theme</span><small>Dark, light or device setting</small></div><button class="chip" data-action="cycle-theme">${capitalize(state.settings.theme)}</button></div>${toggleRow('Privacy curtain in app switcher','privacyCurtain')}</section></div>
  <div class="settings-group"><h3>Backup & data</h3><section class="card"><button class="secondary-button" data-action="export-backup">Export backup</button><button class="secondary-button" data-action="restore-backup" style="margin-top:10px">Restore backup</button><p class="muted" style="font-size:12px">Last backup: ${state.settings.lastBackupAt?fmtDate(state.settings.lastBackupAt.slice(0,10)):'Never'}</p><button class="danger-button" data-action="delete-all" style="margin-top:12px">Delete all data</button></section></div>
  <div class="settings-group"><h3>About</h3><section class="card"><p><b>Luna Daily v${APP_VERSION}</b></p><p class="muted">This tracker provides estimates and general educational information. It cannot diagnose a condition, confirm ovulation or pregnancy, or replace qualified medical advice.</p>${state.settings.showFertileWindow?'<p class="warning">Calendar fertility estimates should not be used as your only method of contraception.</p>':''}</section></div>`;
}
function toggleRow(label,key){return `<div class="toggle-row"><span>${label}</span><button class="toggle ${state.settings[key]?'on':''}" data-action="toggle-setting" data-key="${key}" role="switch" aria-checked="${state.settings[key]}"></button></div>`}

let modalReturnFocus=null;
function showModal(html){
  if(!$('#modalRoot').innerHTML)modalReturnFocus=document.activeElement;
  $('#modalRoot').innerHTML=`<div class="modal-backdrop"><section class="modal-sheet" role="dialog" aria-modal="true" tabindex="-1">${html}</section></div>`;
  const sheet=$('.modal-sheet'),heading=sheet.querySelector('h2');
  if(heading){heading.id='modalTitle';sheet.setAttribute('aria-labelledby','modalTitle')}
  syncChipState(sheet);
  sheet.focus({preventScroll:true});
}
function closeModal(){
  $('#modalRoot').innerHTML='';pendingBackup=null;
  if(modalReturnFocus&&document.contains(modalReturnFocus))modalReturnFocus.focus({preventScroll:true});
  modalReturnFocus=null;
}
// Expose chip selection to screen readers: single-choice and multi-choice chips act as toggle buttons.
function syncChipState(root){$$('.chips .chip',root).forEach(chip=>chip.setAttribute('aria-pressed',String(chip.classList.contains('selected')||chip.classList.contains('period-selected'))))}
function onboardingModal(){showModal(`<div class="modal-head"><h2>Set up your cycle</h2><button class="close-button" data-action="close-modal">×</button></div><form id="onboardingForm"><div class="field"><label for="recentStart">First day of your most recent period</label><input class="input" id="recentStart" name="recentStart" type="date" max="${todayISO()}" value="${state.settings.recentPeriodStart}" required></div><div class="field"><label>Typical cycle length</label><div class="chips" data-single="cycleLength">${[24,26,28,30,32,35].map(v=>`<button type="button" class="chip ${v===28?'selected':''}" data-value="${v}">${v} days</button>`).join('')}</div><input type="hidden" name="cycleLength" value="28"></div><div class="field"><label>Typical period length</label><div class="chips" data-single="periodLength">${[3,4,5,6,7].map(v=>`<button type="button" class="chip ${v===5?'selected':''}" data-value="${v}">${v} days</button>`).join('')}</div><input type="hidden" name="periodLength" value="5"></div><label class="toggle-row"><span>I understand that deleting browser or app data may remove my entries.</span><input type="checkbox" name="ack" required></label><button class="primary-button" type="submit">Create my tracker</button></form>`)}

function chipField(label,kind,name,options,isSelected,{hidden=true,selectedClass='selected',labelOf=sentenceCase}={}){
  const value=options.find(isSelected);
  return `<div class="field"><label>${label}</label><div class="chips" data-${kind}="${name}">${options.map(v=>`<button type="button" class="chip ${isSelected(v)?selectedClass:''}" data-value="${v}">${labelOf(v)}</button>`).join('')}</div>${kind==='single'&&hidden?`<input type="hidden" name="${name}" value="${value??''}">`:''}</div>`;
}
function logModal(date){
  const l=state.logs[date]||{date,bleeding:'none',countsAsPeriod:false,symptoms:[],moods:[],energy:null,sleepHours:'',sleepQuality:'',cervicalFluid:null,sexualActivity:[],pregnancyTest:null,ovulationTest:null,medication:'',notes:''};
  const bleed=['none','spotting','light','medium','heavy'];const symptoms=['cramps','bloating','headache','migraine','breast tenderness','back pain','pelvic pain','nausea','digestive changes','acne','cravings','fatigue','dizziness','hot flushes'];const moods=['calm','happy','confident','sociable','focused','sensitive','anxious','irritable','low','overwhelmed','tearful','emotionally flat'];
  const energyLabels=['Very low','Low','Average','High','Very high'];
  // Less-used fields live under "More details", opened automatically when the entry already uses them.
  const hasMore=Boolean(l.sleepHours||l.sleepQuality||l.cervicalFluid||(l.sexualActivity||[]).length||l.pregnancyTest||l.ovulationTest||l.medication||l.notes);
  const moreParts=['sleep',state.settings.trackCervicalFluid&&'cervical fluid',state.settings.trackSexualActivity&&'activity',state.settings.trackTests&&'tests','medication','notes'].filter(Boolean);
  const moreSummary=sentenceCase(moreParts.slice(0,-1).join(', ')+' and '+moreParts.at(-1));
  showModal(`<div class="modal-head"><div><p class="eyebrow">Daily log</p><h2>${fmtDate(date,{weekday:'long',day:'numeric',month:'long'})}</h2></div><button class="close-button" data-action="close-modal" aria-label="Close">×</button></div><form id="logForm" data-date="${date}">
  ${chipField('Bleeding','single','bleeding',bleed,v=>l.bleeding===v,{selectedClass:'period-selected'})}
  <label class="switch-row"><span><b>Count as part of a period</b><small>On automatically for light, medium or heavy bleeding. Spotting only starts a new cycle if you turn this on.</small></span><input type="checkbox" class="switch" name="countsAsPeriod" role="switch" ${l.countsAsPeriod?'checked':''}></label>
  ${chipField('Physical symptoms','multi','symptoms',symptoms,v=>l.symptoms.some(s=>s.name===v))}
  ${chipField('Mood','multi','moods',moods,v=>l.moods.includes(v))}
  ${chipField('Energy','single','energy',[1,2,3,4,5],v=>l.energy===v,{labelOf:v=>energyLabels[v-1]})}
  <details class="more-details" ${hasMore?'open':''}><summary><span><b>More details</b><small>${moreSummary}</small></span></summary>
    <div class="field"><label for="sleepHours">Sleep hours</label><input class="input" id="sleepHours" name="sleepHours" type="number" inputmode="decimal" min="0" max="24" step="0.5" value="${l.sleepHours||''}"></div>
    ${chipField('Sleep quality','single','sleepQuality',['poor','fair','good','excellent'],v=>l.sleepQuality===v)}
    ${state.settings.trackCervicalFluid?chipField('Cervical fluid','single','cervicalFluid',['dry','sticky','creamy','watery','egg-white','unsure'],v=>l.cervicalFluid===v):''}
    ${state.settings.trackSexualActivity?chipField('Sexual activity','multi','sexualActivity',['sexual activity','protected','unprotected','high libido','low libido'],v=>(l.sexualActivity||[]).includes(v)):''}
    ${state.settings.trackTests?chipField('Pregnancy test','single','pregnancyTest',['positive','negative','unclear'],v=>l.pregnancyTest===v)+chipField('Ovulation test','single','ovulationTest',['positive','negative','unclear'],v=>l.ovulationTest===v):''}
    <div class="field"><label for="medication">Medication or relief used</label><input class="input" id="medication" name="medication" maxlength="200" value="${escapeHTML(l.medication||'')}"></div>
    <div class="field"><label for="notes">Notes</label><textarea class="input" id="notes" name="notes" maxlength="2000">${escapeHTML(l.notes||'')}</textarea></div>
  </details>
  <div class="sheet-footer">${state.logs[date]?'<button type="button" class="danger-button" data-action="delete-log" data-date="'+date+'">Delete</button>':''}<button class="primary-button" type="submit">Save entry</button></div></form>`);
}
function celebrateFirstCycle(){
  showModal(`<div class="celebration" aria-hidden="true">${Array.from({length:18},(_,i)=>`<i style="--i:${i}"></i>`).join('')}</div>
    <div class="celebration-copy"><div class="hero-orb"><span>◐</span></div><p class="eyebrow">Milestone</p><h2>Your first full cycle is recorded</h2>
    <p class="muted">Luna Daily can now use your own history for its estimates, and they’ll get better with every cycle you log.</p>
    <button class="primary-button" data-action="close-modal">Lovely</button></div>`);
}
function editCycleModal(){showModal(`<div class="modal-head"><h2>Cycle settings</h2><button class="close-button" data-action="close-modal">×</button></div><form id="cycleSettingsForm"><div class="field"><label for="recentPeriodStart">Most recent known period start</label><input class="input" id="recentPeriodStart" name="recentPeriodStart" type="date" max="${todayISO()}" value="${state.settings.recentPeriodStart}"></div><div class="field"><label for="typicalCycleLength">Typical cycle length</label><input class="input" id="typicalCycleLength" name="typicalCycleLength" type="number" min="15" max="60" value="${state.settings.typicalCycleLength}"></div><div class="field"><label for="typicalPeriodLength">Typical period length</label><input class="input" id="typicalPeriodLength" name="typicalPeriodLength" type="number" min="1" max="14" value="${state.settings.typicalPeriodLength}"></div><button class="primary-button">Save settings</button></form>`)}

function bindEvents(){
  document.addEventListener('click',async e=>{
    const btn=e.target.closest('[data-action],.nav-item,.chips .chip');if(!btn)return;
    if(btn.classList.contains('nav-item')){navigate(btn.dataset.route);return}
    if(btn.matches('.chips .chip')){const group=btn.closest('.chips');if(group.dataset.single){group.querySelectorAll('.chip').forEach(x=>x.classList.remove('selected','period-selected'));btn.classList.add(group.dataset.single==='bleeding'?'period-selected':'selected');group.parentElement.querySelector(`input[name="${group.dataset.single}"]`).value=btn.dataset.value;if(group.dataset.single==='bleeding'){const box=btn.closest('form')?.querySelector('input[name="countsAsPeriod"]');if(box)box.checked=PERIOD_BLEEDING.includes(btn.dataset.value)}}else btn.classList.toggle('selected');syncChipState(group);return}
    const a=btn.dataset.action;
    if(a==='start-onboarding')onboardingModal();
    if(a==='close-modal')closeModal();
    if(a==='log-date')logModal(btn.dataset.date);
    if(a==='select-day'&&!suppressDayTap){selectedCalendarDate=btn.dataset.date;renderCalendar()}
    if(a==='month-prev')changeMonth(-1);
    if(a==='month-next')changeMonth(1);
    if(a==='toggle-setting'){const k=btn.dataset.key;state.settings[k]=!state.settings[k];haptic();await saveState();render()}
    if(a==='cycle-theme'){state.settings.theme={dark:'light',light:'system',system:'dark'}[state.settings.theme];await saveState();render()}
    if(a==='edit-cycle-settings')editCycleModal();
    if(a==='export-backup')backupPrompt();
    if(a==='restore-backup')restoreBackupPrompt();
    if(a==='save-backup')await saveBackupFile();
    if(a==='dismiss-notice'){
      const key=btn.dataset.key,days=btn.dataset.days;
      state.notifications.dismissed[key]=days==='forever'?'forever':addDays(todayISO(),Number(days)||0);
      await saveState();render();
    }
    if(a==='ack-update'){state.notifications.lastSeenAppVersion=APP_VERSION;state.notifications.updatedFromVersion=null;await saveState();render()}
    if(a==='view-calendar')navigate('calendar');
    if(a==='why-estimate')whyEstimateModal();
    if(a==='manage-cycles'){closeModal();navigate('insights');setTimeout(()=>$('#cycleList')?.scrollIntoView({behavior:'smooth',block:'start'}),50)}
    if(a==='period-started'){
      const day=cycleData().cycleDay;
      // A tap early in a cycle is more likely a mistake: check before starting a new cycle.
      if(day<15&&!btn.dataset.confirmed)showModal(`<div class="modal-head"><h2>Start a new period?</h2><button class="close-button" data-action="close-modal" aria-label="Close">×</button></div><p class="muted">You’re on day ${day} of your current cycle. Logging a period today starts a new cycle from today.</p><div class="button-row"><button class="secondary-button" data-action="close-modal">Cancel</button><button class="primary-button" data-action="period-started" data-confirmed="1">Yes, log it</button></div>`);
      else await saveLog(todayISO(),withBleeding(todayISO(),'medium'),{message:'Period start logged'});
    }
    if(a==='quick-flow')await saveLog(todayISO(),withBleeding(todayISO(),btn.dataset.value),{message:`${sentenceCase(btn.dataset.value)} flow logged`});
    if(a==='period-ended'){const p=currentPeriod();if(p){state.periodEnds=[...new Set([...(state.periodEnds||[]),p.endDate])];rebuildPeriods();await saveState();render();haptic();toast(`Period marked as ended on ${fmtDate(p.endDate,{day:'numeric',month:'short'})}`)}}
    if(a==='toggle-exclude'){const d=btn.dataset.date,set=new Set(state.excludedCycleStarts);set.has(d)?set.delete(d):set.add(d);state.excludedCycleStarts=[...set];haptic();await saveState();render()}
    if(a==='toggle-reminder'){const k=btn.dataset.key;state.settings.reminderTypes={...defaultState.settings.reminderTypes,...state.settings.reminderTypes};state.settings.reminderTypes[k]=!state.settings.reminderTypes[k];haptic();await saveState();render()}
    if(a==='calendar-today'){calendarCursor=new Date();calendarCursor.setDate(1);selectedCalendarDate=todayISO();renderCalendar()}
    if(a==='open-month'){const d=parseISO(btn.dataset.date);calendarCursor=new Date(d.getFullYear(),d.getMonth(),1);selectedCalendarDate=btn.dataset.date;navigate('calendar')}
    if(a==='view-insights')navigate('insights');
    if(a==='scroll-cycle')document.querySelector('.phase-journey')?.scrollIntoView({behavior:'smooth',block:'center'});
    if(a==='mark-cycle-summary'){
      const cycleStart=btn.dataset.key.split(':').slice(1).join(':');
      if(!state.notifications.seenCycleSummaries.includes(cycleStart))state.notifications.seenCycleSummaries.push(cycleStart);
      await saveState();render();
    }
    if(a==='delete-log'){delete state.logs[btn.dataset.date];rebuildPeriods();await saveState();closeModal();render();toast('Entry deleted')}
    if(a==='delete-all')deleteAllPrompt();
  });
  document.addEventListener('submit',async e=>{
    e.preventDefault();const f=e.target;
    if(f.id==='onboardingForm'){const data=new FormData(f);state.settings.recentPeriodStart=data.get('recentStart');state.settings.typicalCycleLength=Number(data.get('cycleLength'));state.settings.typicalPeriodLength=Number(data.get('periodLength'));state.onboardingComplete=true;state.logs[state.settings.recentPeriodStart]=seedPeriodLog(state.settings.recentPeriodStart);rebuildPeriods();await saveState();closeModal();setHeader();render();toast('Your tracker is ready')}
    if(f.id==='logForm'){const data=new FormData(f),date=f.dataset.date;const existing=state.logs[date];await saveLog(date,{date,bleeding:data.get('bleeding'),countsAsPeriod:data.get('countsAsPeriod')==='on',symptoms:selectedValues(f,'symptoms').map(name=>({name,severity:'moderate'})),moods:selectedValues(f,'moods'),energy:Number(data.get('energy'))||null,sleepHours:data.get('sleepHours')?Number(data.get('sleepHours')):'',sleepQuality:data.get('sleepQuality')||'',cervicalFluid:data.get('cervicalFluid')||null,sexualActivity:selectedValues(f,'sexualActivity'),pregnancyTest:data.get('pregnancyTest')||null,ovulationTest:data.get('ovulationTest')||null,medication:data.get('medication').trim(),notes:data.get('notes').trim(),createdAt:existing?.createdAt||new Date().toISOString(),updatedAt:new Date().toISOString()})}
    if(f.id==='cycleSettingsForm'){const data=new FormData(f);setRecentPeriodStart(data.get('recentPeriodStart'));state.settings.typicalCycleLength=clamp(Number(data.get('typicalCycleLength')),15,60);state.settings.typicalPeriodLength=clamp(Number(data.get('typicalPeriodLength')),1,14);await saveState();closeModal();render();toast('Settings saved')}
    if(f.id==='backupForm'){const data=new FormData(f),password=String(data.get('password')||''),confirm=String(data.get('confirmPassword')||'');if(password&&password.length<8){toast('Use at least 8 characters');return}if(password!==confirm){toast('Passwords do not match');return}await exportBackup(password)}
    if(f.id==='restoreForm')await restoreFromFile(f);
    if(f.id==='deleteAllForm'){if(new FormData(f).get('confirm')==='DELETE'){state=structuredClone(defaultState);await saveState();closeModal();route='today';render();toast('All data deleted')}else toast('Type DELETE exactly')}
  });
  $('#quickBackupBtn').addEventListener('click',backupPrompt);
  document.addEventListener('visibilitychange',()=>{
    if(state.settings.privacyCurtain)$('#privacyCurtain').classList.toggle('show',document.hidden);
    // An installed web app can stay in memory overnight; refresh dates and reminders when it is reopened on a new day.
    if(!document.hidden&&renderedOn!==todayISO()){setHeader();if(!$('#modalRoot').innerHTML)render()}
  });
  document.addEventListener('keydown',e=>{if(e.key==='Escape'&&$('#modalRoot').innerHTML)closeModal()});
  // Swipe left or right on the calendar to change month.
  let swipe=null;
  document.addEventListener('touchstart',e=>{const grid=e.target.closest('.calendar-grid');swipe=grid&&e.touches.length===1?{x:e.touches[0].clientX,y:e.touches[0].clientY}:null},{passive:true});
  document.addEventListener('touchend',e=>{
    if(!swipe)return;const t=e.changedTouches[0],dx=t.clientX-swipe.x,dy=t.clientY-swipe.y;swipe=null;
    if(Math.abs(dx)>50&&Math.abs(dx)>Math.abs(dy)*1.5){suppressDayTap=true;changeMonth(dx<0?1:-1);setTimeout(()=>suppressDayTap=false,350)}
  },{passive:true});
}
function selectedValues(form,name){const group=form.querySelector(`[data-multi="${name}"]`);return group?[...group.querySelectorAll('.chip.selected')].map(x=>x.dataset.value):[]}

function backupPrompt(){
  showModal(`<div class="modal-head"><div><p class="eyebrow">Private backup</p><h2>Export your data</h2></div><button class="close-button" data-action="close-modal">×</button></div>
  <form id="backupForm">
    <p class="muted">Create an encrypted backup for safer storage, or leave the password blank for a standard readable JSON backup.</p>
    <div class="field"><label for="backupPassword">Backup password (optional)</label><input class="input" id="backupPassword" name="password" type="password" minlength="8" autocomplete="new-password" placeholder="At least 8 characters"></div>
    <div class="field"><label for="backupPasswordConfirm">Confirm password</label><input class="input" id="backupPasswordConfirm" name="confirmPassword" type="password" autocomplete="new-password"></div>
    <p class="warning">An encrypted backup cannot be restored without its password.</p>
    <button class="primary-button">Export backup</button>
  </form>`);
}
async function deriveKey(password,salt){
  const material=await crypto.subtle.importKey('raw',new TextEncoder().encode(password),'PBKDF2',false,['deriveKey']);
  return crypto.subtle.deriveKey({name:'PBKDF2',salt,iterations:250000,hash:'SHA-256'},material,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);
}
function bytesToB64(bytes){let str='';bytes.forEach(b=>str+=String.fromCharCode(b));return btoa(str)}
function b64ToBytes(str){return Uint8Array.from(atob(str),c=>c.charCodeAt(0))}
async function exportBackup(password=''){
  try{
    const payload={schemaVersion:2,appVersion:APP_VERSION,exportedAt:new Date().toISOString(),data:state};
    let output,ext='json';
    if(password){
      const salt=crypto.getRandomValues(new Uint8Array(16)),iv=crypto.getRandomValues(new Uint8Array(12));
      const key=await deriveKey(password,salt);
      const encrypted=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv},key,new TextEncoder().encode(JSON.stringify(payload))));
      output=JSON.stringify({format:'luna-encrypted-backup',version:1,kdf:'PBKDF2-SHA256',iterations:250000,cipher:'AES-GCM',salt:bytesToB64(salt),iv:bytesToB64(iv),data:bytesToB64(encrypted)},null,2);
      ext='luna';
    }else output=JSON.stringify(payload,null,2);
    // Encryption takes long enough that the original tap no longer counts as a user gesture for the share sheet,
    // so the file is prepared first and saved from a second tap.
    pendingBackup={name:`luna-daily-backup-${todayISO()}.${ext}`,text:output,encrypted:Boolean(password)};
    showModal(`<div class="modal-head"><div><p class="eyebrow">Private backup</p><h2>Your backup is ready</h2></div><button class="close-button" data-action="close-modal">×</button></div>
      <p class="muted">${pendingBackup.encrypted?'Encrypted with your password.':'Readable JSON backup with no password.'} Save it somewhere private, such as Files or iCloud Drive.</p>
      <p class="muted" style="font-size:12px">${escapeHTML(pendingBackup.name)}</p>
      <button class="primary-button" data-action="save-backup">Save backup</button>`);
  }catch(e){toast('Backup could not be created')}
}
async function saveBackupFile(){
  if(!pendingBackup)return;
  const {name,text,encrypted}=pendingBackup;
  // text/plain is accepted by the share sheet on every platform; the .json or .luna name is what restore checks.
  const file=typeof File==='function'?new File([text],name,{type:'text/plain'}):null;
  let saved=false;
  if(file&&navigator.canShare?.({files:[file]})){
    try{await navigator.share({files:[file],title:'Luna Daily backup'});saved=true}
    catch(e){
      if(e?.name==='AbortError'){toast('Backup not saved');return}
      // Any other share failure falls through to a normal download.
    }
  }
  if(!saved){
    const url=URL.createObjectURL(new Blob([text],{type:'application/octet-stream'})),a=document.createElement('a');
    a.href=url;a.download=name;document.body.append(a);a.click();a.remove();
    // Revoking immediately can cancel the download in Safari.
    setTimeout(()=>URL.revokeObjectURL(url),60000);
  }
  state.settings.lastBackupAt=new Date().toISOString();await saveState();closeModal();render();toast(encrypted?'Encrypted backup saved':'Backup saved');
}
function restoreBackupPrompt(){showModal(`<div class="modal-head"><div><p class="eyebrow">Restore</p><h2>Restore a backup</h2></div><button class="close-button" data-action="close-modal">×</button></div><form id="restoreForm"><div class="field"><label for="backupFile">Choose a Luna Daily backup</label><input class="input" id="backupFile" name="backupFile" type="file" accept="application/json,.json,.luna" required></div><div class="field"><label for="restorePassword">Password (encrypted backups only)</label><input class="input" id="restorePassword" name="password" type="password" autocomplete="current-password"></div><p class="warning">Restoring replaces the data currently held in this app.</p><button class="primary-button">Restore backup</button></form>`)}
async function restoreFromFile(form){
  try{
    const fd=new FormData(form),file=fd.get('backupFile'),password=String(fd.get('password')||''),raw=JSON.parse(await file.text());let parsed=raw;
    if(raw.format==='luna-encrypted-backup'){
      if(!password) throw new Error('Password required');
      const key=await deriveKey(password,b64ToBytes(raw.salt));
      const decrypted=await crypto.subtle.decrypt({name:'AES-GCM',iv:b64ToBytes(raw.iv)},key,b64ToBytes(raw.data));
      parsed=JSON.parse(new TextDecoder().decode(decrypted));
    }
    if(![1,2].includes(parsed.schemaVersion)||!parsed.data?.settings||!parsed.data?.logs)throw new Error('Invalid');
    state={...structuredClone(defaultState),...parsed.data,settings:{...defaultState.settings,...parsed.data.settings},notifications:{...structuredClone(defaultState.notifications),...parsed.data.notifications,dismissed:{...parsed.data.notifications?.dismissed},seenCycleSummaries:[...(parsed.data.notifications?.seenCycleSummaries||[])]}};migrateState(parsed.data.version||parsed.appVersion);
    await saveState();closeModal();render();toast('Backup restored');
  }catch(e){toast('Backup could not be restored. Check the file and password.')}
}
function deleteAllPrompt(){showModal(`<div class="modal-head"><h2>Delete all data</h2><button class="close-button" data-action="close-modal">×</button></div><form id="deleteAllForm"><p class="warning">This permanently removes all locally stored cycle records and settings from this app.</p><div class="field"><label for="confirmDelete">Type DELETE to confirm</label><input class="input" id="confirmDelete" name="confirm" autocomplete="off"></div><button class="danger-button">Delete everything</button></form>`)}
function capitalize(s){return String(s||'').replace(/\b\w/g,c=>c.toUpperCase())}
function escapeHTML(s){return String(s).replace(/[&<>'"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[c]))}

async function init(){
  try{await openDB();const saved=await dbGet();if(saved){const previousVersion=saved.version||'unknown';state={...structuredClone(defaultState),...saved,settings:{...defaultState.settings,...saved.settings},notifications:{...defaultState.notifications,...saved.notifications,dismissed:{...defaultState.notifications.dismissed,...saved.notifications?.dismissed},seenCycleSummaries:[...(saved.notifications?.seenCycleSummaries||[])]}};if(previousVersion!==APP_VERSION){state.notifications.updatedFromVersion=previousVersion;state.notifications.lastSeenAppVersion=previousVersion;}migrateState(previousVersion);}else await dbPut(state)}catch(e){
    storageMode='localstorage';
    try{const raw=localStorage.getItem(DB_NAME);if(raw){const saved=JSON.parse(raw),previousVersion=saved.version||'unknown';state={...structuredClone(defaultState),...saved,settings:{...defaultState.settings,...saved.settings},notifications:{...defaultState.notifications,...saved.notifications,dismissed:{...defaultState.notifications.dismissed,...saved.notifications?.dismissed},seenCycleSummaries:[...(saved.notifications?.seenCycleSummaries||[])]}};if(previousVersion!==APP_VERSION){state.notifications.updatedFromVersion=previousVersion;state.notifications.lastSeenAppVersion=previousVersion;}migrateState(previousVersion);}else localStorage.setItem(DB_NAME,JSON.stringify(state));}
    catch(err){alert('Luna Daily could not access private browser storage on this device.');return}
  }
  if(state.version!==APP_VERSION||state.notifications.updatedFromVersion)await saveState();
  if('serviceWorker'in navigator)navigator.serviceWorker.register('./service-worker.js').catch(()=>{});
  if(navigator.storage?.persist)navigator.storage.persist().catch(()=>{});
  bindEvents();setHeader();render();
}
if (globalThis.__LUNA_TEST_MODE__) {
  globalThis.__LUNA_TEST_API__ = {
    parseISO, dateToISO, addDays, daysBetween, clamp, mean, rebuildPeriods, cycleData, buildNotifications, notificationKey, isNotificationDismissed,
    averagePeriodLength, migrateState, setRecentPeriodStart, compareVersions, isPeriodLog,
    fertileWindow, projectedCycles, ringSegments, calendarMarks, sentenceCase,
    median, quantile, cycleTrend, cycleSummary, saveLog, withBleeding, currentPeriod, reminderOn,
    setState(value) { state = structuredClone(value); },
    getState() { return structuredClone(state); },
    defaultState: structuredClone(defaultState)
  };
} else {
  init();
}
