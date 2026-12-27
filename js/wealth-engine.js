(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory()
  else root.ToujiWealth = factory()
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict'
  const DAY = 86400000
  const cents = x => Math.round(x * 100)
  function time(day) {
    if (!/^\d{4}-\d\d-\d\d$/.test(day)) return NaN
    const t = Date.parse(day + 'T00:00:00Z')
    return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === day ? t : NaN
  }

  // One observation per ledger per local calendar date. Never derive a past value from current prices.
  function observation(day, assets, principal, estimated) {
    if (!Number.isFinite(time(day)) || ![assets, principal].every(v => Number.isFinite(v) && Number.isSafeInteger(cents(v))) || principal < 0) return null
    return {id:'wealth:'+day, kind:'wealth', day, assets:cents(assets)/100, principal:cents(principal)/100, estimated:!!estimated}
  }
  function same(a,b) {
    return !!a && !!b && a.id === b.id && a.assets === b.assets && a.principal === b.principal && a.estimated === b.estimated
  }
  function history(docs, today, live) {
    const points = new Map()
    for (const doc of docs) {
      if (doc.kind !== 'wealth' || doc.day > today) continue
      const valid = observation(doc.day,doc.assets,doc.principal,doc.estimated)
      if (valid && valid.id === doc.id) points.set(doc.day,valid)
    }
    if (live && live.day === today) points.set(today,live)
    return [...points.values()].sort((a,b)=>a.day.localeCompare(b.day)).map(row=>({
      ...row, net:(cents(row.assets)-cents(row.principal))/100
    }))
  }
  function previousMonth(rows,today) {
    const start = time(today.slice(0,7)+'-01')
    const month = new Date(start-DAY).toISOString().slice(0,7)
    return rows.slice().reverse().find(row=>row.day.startsWith(month))
  }
  function series(rows, field, today, days) {
    const cutoff = days ? time(today) - (days-1)*DAY : -Infinity
    const result = []
    for (const row of rows) {
      const x = time(row.day)
      if (x < cutoff) continue
      const prev = result[result.length-1]
      if (prev && x-prev.x > DAY) result.push({x:prev.x+DAY,y:null})
      result.push({x,y:row[field],estimated:field!=='principal' && row.estimated})
    }
    return result
  }
  // Includes today, excludes paid items. Arrears are separate from future cash needs.
  function upcoming(events,today,days) {
    const start = time(today), end = start + days*DAY
    const byDate = new Map()
    let total = 0, overdue = 0
    for (const e of events) {
      const t = time(e.date)
      if (e.paid || !Number.isFinite(t) || !Number.isFinite(e.amount) || e.amount <= 0 || t >= end) continue
      if (t < start) {
        if (e.kind === 'maturity') overdue += cents(e.amount)
        continue
      }
      const item = byDate.get(e.date) || {date:e.date,amount:0,count:0,maturity:false,interest:false}
      item.amount += cents(e.amount)
      total += cents(e.amount)
      item.count++
      item.maturity ||= e.kind === 'maturity'
      item.interest ||= e.interest > 0
      byDate.set(e.date,item)
    }
    const dates = [...byDate.values()].sort((a,b)=>a.date.localeCompare(b.date))
    const priority = dates.slice(0,2)
    if (dates.length > 2) priority[1] = dates.slice(1).reduce((a,b)=>a.amount>=b.amount?a:b)
    return {amount:total/100,overdue:overdue/100,days:priority.map(d=>({...d,amount:d.amount/100})),more:dates.length-priority.length}
  }

  // Do not add a position value to the account that already contains it.
  function allocation(accounts, entries, holdings, byHoldings) {
    const sums = new Map()
    const add = (key,amount) => {
      if (Number.isFinite(amount) && amount>0) sums.set(key,(sums.get(key)||0)+cents(amount))
    }
    if (byHoldings) {
      for (const p of holdings) add(p.label,p.value)
    } else {
      if (accounts.some(a=>a.assumed<0)) return []
      const types = new Map()
      for (const e of entries) {
        if (!e.exchange || !e.assetType) continue
        if (!types.has(e.exchange)) types.set(e.exchange,new Set())
        types.get(e.exchange).add(e.assetType)
      }
      for (const a of accounts) {
        const set = types.get(a.name)
        const label = !set ? '未分类' : set.size>1 ? '混合账户' : [...set][0]
        add(label,a.assumed)
      }
    }
    const total = [...sums.values()].reduce((a,b)=>a+b,0)
    return [...sums].filter(([,n])=>n>0).sort((a,b)=>b[1]-a[1])
      .map(([label,n])=>({label,value:n/100,pct:n*100/total}))
  }
  // Cumulative rows already contain the first deposit. Compare with the last
  // total before the window, never with the first transaction inside it.
  function flowWindow(rows,today,days) {
    if (!days) return {points:rows}
    const end = time(today)
    const start = end-(days-1)*DAY
    let prior = null
    const points = []
    for (const row of rows) {
      const t = time(row.day)
      if (t < start) prior = row
      else if (t <= end) points.push(row)
    }
    const last = points[points.length-1] || prior
    const from = new Date(start).toISOString().slice(0,10)
    if (prior && points[0]?.day !== from) points.unshift({...prior,day:from})
    if (prior && points.length===1 && points[0].day!==today) points.push({...prior,day:today})
    return {points,
      in:(cents(last?.cumIn||0)-cents(prior?.cumIn||0))/100,
      out:(cents(last?.cumOut||0)-cents(prior?.cumOut||0))/100}
  }
  return { observation, flowWindow, same, history, previousMonth, series, upcoming, allocation }
})
