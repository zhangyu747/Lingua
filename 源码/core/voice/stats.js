"use strict";
const {day}=require("../desktop/history");
const {writeFileAtomic}=require("../config");
const {read}=require("./settings");
const path=require("node:path");
function empty() {
  return {count:0,success:0,failed:0,cancelled:0,durationMs:0,
    serviceDurationMs:0,inputTokens:0,outputTokens:0,latencySumMs:0,latencySamples:0};
}
function increment(row,event) {
  row.count++;
  if(event.type==="final")row.success++;
  else if(event.type==="cancelled")row.cancelled++;
  else row.failed++;
  row.durationMs+=event.durationMs;
  for(const [key,target] of [["durationMs","serviceDurationMs"],["inputTokens","inputTokens"],["outputTokens","outputTokens"]]){
    const value=event.usage?.[key];
    if(Number.isFinite(value)&&value>=0) row[target]+=value;
  }
  if(event.type==="final" && event.latencyMs!=null) {
    row.latencySamples++;
    row.latencySumMs+=event.latencyMs;
  }
}
function summary(row) {
  return {...row,averageLatencyMs:row.latencySamples?Math.round(row.latencySumMs/row.latencySamples):null};
}
function bucket(){return {...empty(),models:[]};}
function view(row){return {...summary(row),models:row.models.map(summary)};}
class Stats {
  constructor(dir) {
    this.file=path.join(dir,"voice-usage.json");
    const {days={},total=bucket()}=read(this.file);
    this.days=days; this.total=total;
  }
  add({provider,model},event,now=Date.now()) {
    const date=day(now);
    const daily=this.days[date]??=bucket();
    for(const row of [daily,this.total]) {
      increment(row,event);
      let modelRow=row.models.find(x=>x.provider===provider&&x.model===model);
      if(!modelRow)row.models.push(modelRow={provider,model,...empty()});
      increment(modelRow,event);
    }
    writeFileAtomic(this.file,JSON.stringify({days:this.days,total:this.total}));
  }
  view(now=Date.now()){
    return {date:day(now),today:view(this.days[day(now)]||bucket()),total:view(this.total)};
  }
}
module.exports={Stats};
