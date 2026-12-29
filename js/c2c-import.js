(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory()
  else root.ToujiC2C = factory()
})(typeof self !== 'undefined' ? self : this, function () {
  // 从交易所 C2C 订单列表的文字里读出订单。文字可以来自本地 OCR，也可以是手机
  // 「复制截图中的文字」粘贴进来的 —— 两种来源的换行和顺序不一样，所以不按行解析，
  // 而是先按「出售 / 购买 XXX」切块，再在块里各找各的字段。
  // 版式固定、规则可解释，不需要模型；读错的数字靠「单价 × 数量 ≈ 金额」拦下来。

  const SIDES = { 购买: 'buy', 买入: 'buy', 出售: 'sell', 卖出: 'sell' }
  const HEADER = /(购买|买入|出售|卖出)\s*([A-Za-z]{2,6})(?![A-Za-z])/g
  const DONE = /交易完成|已完成|订单完成/
  const CANCELLED = /已取消|交易取消|订单取消|已关闭/
  const PENDING = /待付款|待支付|待放币|待确认|申诉中|处理中|待收款/
  // 商家名后面跟着的徽标文字，不是名字的一部分。
  const BADGES = /^(冻结赔付|新手友好|认证商家|认证商户|优选商家|钻石商家|皇冠商家|保证金|免手续费|秒放币|实名|已实名)$/

  // 拿不准的地方写在文字里的标记，和对应的问题。
  const MARKS = { 日期: 'date-corrected', 单价: 'price-corrected', 数量: 'quantity-corrected', 金额: 'total-corrected' }

  const KEYWORDS = new RegExp(
    ['购买', '买入', '出售', '卖出', '价格', '数量', '交易完成', '已完成', '订单完成', '已取消', '交易取消', '订单取消', '待付款', '待放币', '申诉中']
      .map(word => word.split('').join('[ \\t]+')).join('|'), 'g')

  function number(value) {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : 0
  }

  function round(value, precision) {
    const factor = 10 ** precision
    return Math.round((number(value) + Number.EPSILON) * factor) / factor
  }

  // 全角转半角，统一冒号和斜杠；OCR 和输入法都可能给出全角字符。
  function normalizeText(text) {
    return String(text || '')
      .replace(/[！-～]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
      .replace(/　/g, ' ')
      .replace(/\r\n?/g, '\n')
      // 有的 OCR 模型会在每个汉字之间插空格（「价 格」「数 量」）。只把认得的关键词并回去：
      // 全文都并的话，头像被认成的单个乱码字会粘到商家名后面。
      .replace(KEYWORDS, match => match.replace(/[ \t]+/g, ''))
  }

  // "1,200.50" 的逗号是千分位；"6,7" 的逗号是 OCR 把小数点认错了。
  function parseNumber(raw) {
    let text = String(raw || '').replace(/\s+/g, '')
    text = text.replace(/,(?=\d{3}(?:\D|$))/g, '')
    text = text.replace(/,/g, '.')
    const parts = text.split('.')
    if (parts.length > 2) text = parts.slice(0, -1).join('') + '.' + parts[parts.length - 1]
    return number(text)
  }

  function pad(value) {
    return String(value).padStart(2, '0')
  }

  function parseMoment(block) {
    // 时间里的冒号常被 OCR 读成「:.」「.:」「;」或「.」（「21:.05」「21;05」）：两位数之间夹的这几个符号都当冒号。
    const m = block.match(/(20\d{2})\s*[\/\-.年]\s*(\d{1,2})\s*[\/\-.月]\s*(\d{1,2})\s*日?\s*(\d{1,2})\s*[:：;；.]{1,2}\s*(\d{2})/)
    if (m) {
      const [month, day, hour, minute] = [m[2], m[3], m[4], m[5]].map(Number)
      if (month >= 1 && month <= 12 && day >= 1 && day <= 31 && hour <= 23 && minute <= 59) {
        return { date: `${m[1]}-${pad(month)}-${pad(day)}`, time: `${pad(hour)}:${pad(minute)}` }
      }
    }
    return repairMoment(block)
  }

  // 小字截图里，日期中间的斜杠常被认成 7 或 1：「2026/12/03」读成「2026712703」「2026/12/703」「2026/12103」。
  // 把年份和时间之间的数字取出来，多出来的 7 和 1 当成斜杠去掉，只剩一种合法的月日才采用，并标出来请人核对。
  function repairMoment(block) {
    return repairDay(block) || repairYear(block)
  }

  // 月日清楚、只有年份多读了一位（「20206/12/29」）：去掉一位还是 20xx 的都算候选，
  // 交给 parseOrders 按同一批订单的年份来定。
  function repairYear(block) {
    const m = block.match(/(?:^|\D)(20\d{3})\s*[\/\-.]\s*(\d{1,2})\s*[\/\-.]\s*(\d{1,2})\s+(\d{1,2})\s*[:：;；.]{1,2}\s*(\d{2})(?!\d)/)
    if (!m) return null
    const [month, day, hour, minute] = [m[2], m[3], m[4], m[5]].map(Number)
    if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return null
    const years = [...new Set([...m[1]].map((_, i) => m[1].slice(0, i) + m[1].slice(i + 1)))].filter(y => y.startsWith('20'))
    return { date: `${years[0]}-${pad(month)}-${pad(day)}`, time: `${pad(hour)}:${pad(minute)}`, repaired: true, years }
  }

  function repairDay(block) {
    const m = block.match(/(20\d{2})([\/\-.年月日\d]{3,9}?)\s+(\d{1,2})\s*[:：;；.]{1,2}\s*(\d{2})(?!\d)/)
    if (!m) return null
    const [hour, minute] = [Number(m[3]), Number(m[4])]
    if (hour > 23 || minute > 59) return null
    const digits = m[2].replace(/\D/g, '')
    const extra = digits.length - 4
    if (extra < 0 || extra > 2) return null
    const found = new Set()
    const tryDrop = drop => {
      if (drop.some(i => !'17'.includes(digits[i]))) return
      const kept = [...digits].filter((_, i) => !drop.includes(i)).join('')
      const month = Number(kept.slice(0, 2))
      const day = Number(kept.slice(2))
      if (month >= 1 && month <= 12 && day >= 1 && day <= 31) found.add(`${pad(month)}-${pad(day)}`)
    }
    if (extra === 0) tryDrop([])
    for (let i = 0; i < digits.length && extra >= 1; i++) {
      if (extra === 1) tryDrop([i])
      else for (let j = i + 1; j < digits.length; j++) tryDrop([i, j])
    }
    if (found.size !== 1) return null
    return { date: `${m[1]}-${[...found][0]}`, time: `${pad(hour)}:${pad(minute)}`, repaired: true }
  }

  function parseCounterparty(rest) {
    for (const token of rest.split(/[\s、，,。|｜·]+/)) {
      const clean = token.replace(/^[^一-龥A-Za-z0-9]+|[^一-龥A-Za-z0-9]+$/g, '')
      // 头像、徽章会被 OCR 认成一两个乱码字符，名字至少两个字。
      if (clean.length < 2 || BADGES.test(clean)) continue
      if (/^(价格|数量|购买|出售|买入|卖出|请核对)/.test(clean)) return ''
      return clean.slice(0, 40)
    }
    return ''
  }

  function parseBlock(side, coin, block) {
    const order = { side, coin, date: '', time: '', price: 0, quantity: 0, total: 0, fiat: 'CNY', counterparty: '', status: 'unknown', issues: [] }
    const moment = parseMoment(block)
    if (moment) {
      order.date = moment.date
      order.time = moment.time
      if (moment.repaired) order.issues.push('date-corrected')
      if (moment.years) order.years = moment.years
    }

    if (CANCELLED.test(block)) order.status = 'cancelled'
    else if (DONE.test(block)) order.status = 'done'
    else if (PENDING.test(block)) order.status = 'pending'

    // 数字里混进的 O、o、l、I 是 0 和 1 认错了（「50O0」），先一起取出来，再由 readings() 判断。
    const price = block.match(/价格[\s:：]*(\d[\dOolI.,]*)\s*([A-Za-z]{3})(?![A-Za-z])/)
    if (price) order.fiat = price[2].toUpperCase()
    // 「数量」的第二个字在小字里常被认错（数虽、数是、效量），认这个位置上的任何字；
    // 实在没有标签，就取跟着币种单位的那个数。
    const quantity = block.match(/[数效][量虽吊唱是遇晶呈里重][\s:：]*(\d[\dOolI.,]*)\s*([A-Za-z]{2,6})/) ||
      block.match(new RegExp(`(?:^|\\s)(\\d[\\dOolI.,]*)\\s*(${coin})(?![A-Za-z])`, 'i'))

    // 金额：块里另一个「数字 + 法币」，不是价格那个。
    let total = ''
    const fiatAmount = new RegExp(`(?<![\\w.,])(\\d[\\dOolI.,]*)\\s*${order.fiat}(?![A-Za-z])`, 'gi')
    let found
    while ((found = fiatAmount.exec(block))) {
      if (price && found.index >= price.index && found.index < price.index + price[0].length) continue
      if (parseNumber(plain(found[1])) > 0) { total = found[1]; break }
    }
    settle(order, price ? price[1] : '', quantity ? quantity[1] : '', total)

    if (quantity) order.counterparty = parseCounterparty(block.slice(quantity.index + quantity[0].length))
    return order
  }

  function plain(raw) {
    return String(raw || '').replace(/[Oo]/g, '0').replace(/[lI]/g, '1')
  }

  // 一串数字可能的几种读法，cost 越大越不像。
  function readings(raw) {
    if (!raw) return []
    const text = plain(raw)
    const list = [{ value: parseNumber(text), cost: 0 }]
    // 「1,500」的千分位逗号常被认成点。1.5 和 1500 哪个对，由另外两个数决定。
    if (/^\d{1,3}([.,]\d{3})+$/.test(text)) list.push({ value: number(text.replace(/[.,]/g, '')), cost: 1 })
    // 大号字的 0 有时读成「O0」两个字，去掉多出来的那个。
    if (/[Oo]/.test(raw)) {
      const fewer = String(raw).replace(/[Oo]/g, '')
      list.push({ value: parseNumber(plain(fewer)), cost: 1 })
      list.push({ value: parseNumber(plain(String(raw).replace(/[Oo]/, ''))), cost: 1 })
    }
    return list.filter(item => item.value > 0)
  }

  // 三个数各有几种读法，挑出「单价 × 数量 ≈ 金额」而且改动最少的一组。
  function settle(order, rawPrice, rawQuantity, rawTotal) {
    const prices = readings(rawPrice)
    const quantities = readings(rawQuantity)
    const totals = readings(rawTotal)
    order.price = prices.length ? prices[0].value : 0
    order.quantity = quantities.length ? quantities[0].value : 0
    order.total = totals.length ? totals[0].value : 0
    let best = null
    for (const a of prices) for (const b of quantities) for (const c of totals) {
      if (!agrees(a.value * b.value, c.value)) continue
      const cost = a.cost + b.cost + c.cost
      const off = Math.abs(a.value * b.value - c.value)
      if (!best || cost < best.cost || (cost === best.cost && off < best.off)) best = { cost, off, set: [a.value, b.value, c.value] }
    }
    if (best) [order.price, order.quantity, order.total] = best.set
  }

  // 三个数里有两个就能补出第三个；三个都有就核对。差得多说明有数字读错了。
  // 返回 false 表示这一块连三个数里的两个都没有，多半是被截图边缘或底部菜单挡住了。
  function reconcile(order) {
    const { price, quantity, total } = order
    const known = [price, quantity, total].filter(v => v > 0).length
    if (known < 2) return false
    if (!order.date) order.issues.push('date-missing')
    if (!total) { order.total = wholeAmount(price * quantity, price); order.issues.push('total-computed') }
    else if (!price) { order.price = round(total / quantity, 4); order.issues.push('price-computed') }
    else if (!quantity) { order.quantity = round(total / price, 6); order.issues.push('quantity-computed') }
    else if (!agrees(price * quantity, total)) {
      // OCR 最常见的错是漏掉小数点（6.7 读成 67）。挪一下小数点就对得上的，直接改正并标出来。
      const fixedPrice = shiftToFit(price, total / quantity)
      const fixedQuantity = shiftToFit(quantity, total / price)
      if (fixedPrice) { order.price = fixedPrice; order.issues.push('price-corrected') }
      else if (fixedQuantity) { order.quantity = fixedQuantity; order.issues.push('quantity-corrected') }
      else order.issues.push('mismatch')
    }
    return true
  }

  // 下单多半按整数金额，数量只留两位小数，乘回去会差几分钱（499.98）。差在这个范围内的取整数。
  function wholeAmount(value, price) {
    const whole = Math.round(value)
    return Math.abs(value - whole) <= price * 0.01 + 1e-9 ? whole : round(value, 2)
  }

  function agrees(a, b) {
    return Math.abs(a - b) <= Math.max(1, Math.abs(b) * 0.01)
  }

  // value 的小数点左移 1–4 位后和 expected 对得上（1% 以内），就返回移位后的值。
  function shiftToFit(value, expected) {
    for (let k = 1; k <= 4; k++) {
      const shifted = round(value / 10 ** k, 8)
      if (expected > 0 && Math.abs(shifted - expected) <= expected * 0.01) return shifted
    }
    return 0
  }

  // 每个「出售 / 购买 XXX」一块，读不全的也留着（ok: false），好和另一遍识别的结果对上号。
  function readBlocks(text) {
    const source = normalizeText(text)
    const headers = []
    let m
    HEADER.lastIndex = 0
    while ((m = HEADER.exec(source))) headers.push({ index: m.index, end: m.index + m[0].length, side: SIDES[m[1]], coin: m[2].toUpperCase() })
    const blocks = headers.map((header, i) => {
      const block = source.slice(header.end, i + 1 < headers.length ? headers[i + 1].index : source.length)
      const order = parseBlock(header.side, header.coin, block)
      // 两遍识别合并后写回来的文字里，拿不准的地方带着这行标记。
      for (const [, word] of block.matchAll(/请核对(日期|单价|数量|金额)/g)) order.issues.push(MARKS[word])
      const ok = reconcile(order)
      if (ok && order.fiat !== 'CNY') order.issues.push('not-cny')
      order.issues = [...new Set(order.issues)]
      return { order, ok }
    })
    settleYears(blocks.map(b => b.order).filter(o => o.date))
    return blocks
  }

  // 年份读错（2026 认成 2020）：和这批订单里最常见的年份差一年以上的，改成那个年份。
  // 只差一年的不动，跨年的截图里 12 月和 1 月本来就会挨着。
  function settleYears(orders) {
    const years = new Map()
    orders.filter(o => !o.years).forEach(o => years.set(o.date.slice(0, 4), (years.get(o.date.slice(0, 4)) || 0) + 1))
    const [usual, count] = [...years.entries()].sort((a, b) => b[1] - a[1])[0] || []
    orders.forEach(o => {
      if (o.years) {
        // 多读了一位的年份：和同批订单最近的那个；没有别的订单可比，就取不晚于今年的最近一年。
        const now = new Date().getFullYear()
        const sure = o.years.filter(y => usual ? Math.abs(y - usual) <= 1 : y <= now)
        const target = Number(usual || now)
        const year = sure.sort((a, b) => Math.abs(a - target) - Math.abs(b - target))[0]
        if (year) o.date = year + o.date.slice(4)
        else { o.date = ''; o.time = ''; if (!o.issues.includes('date-missing')) o.issues.push('date-missing') }
        delete o.years
      } else if (usual && count >= 2 && Math.abs(Number(o.date.slice(0, 4)) - Number(usual)) > 1) {
        o.date = usual + o.date.slice(4)
        if (!o.issues.includes('date-corrected')) o.issues.push('date-corrected')
      }
    })
  }

  function parseOrders(text) {
    const blocks = readBlocks(text)
    const orders = blocks.filter(b => b.ok).map(b => b.order)
    const incomplete = blocks.length - orders.length

    // 多张截图会有重叠（上一张的最后一笔是下一张的第一笔），同一笔只留一次。
    const seen = new Set()
    const unique = orders.filter(order => {
      const key = [order.side, order.coin, order.date, order.time, order.total, order.quantity].join('|')
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    return { orders: unique, incomplete, headers: blocks.length }
  }

  // ── 同一张截图读几遍，互相核对 ──────────────────────────────
  // 每一遍错的地方不一样：放大转黑白的那遍小字清楚，缩小的那遍大字清楚。
  // 日期、三个数字、商家名分开投票；几遍说法不一又分不出高下的，标出来请人核对。

  const moment = o => (o.date ? `${o.date} ${o.time}` : '')
  const money = o => [o.price, o.quantity, o.total].join('|')
  const NUMBER_ISSUES = ['total-computed', 'price-computed', 'quantity-computed', 'price-corrected', 'quantity-corrected', 'mismatch']

  function likeness(a, b) {
    if (a.order.coin !== b.order.coin || a.order.side !== b.order.side) return -1
    let score = 0.1
    if (moment(a.order) && moment(a.order) === moment(b.order)) score += 2
    for (const field of ['price', 'quantity', 'total']) if (a.order[field] > 0 && a.order[field] === b.order[field]) score += 1
    if (a.order.counterparty && a.order.counterparty === b.order.counterparty) score += 1
    return score
  }

  // 两遍读出的订单顺序相同，但某一遍可能漏掉一笔的标题：保持顺序，找最像的配法。
  function alignBlocks(base, other) {
    const best = Array.from({ length: base.length + 1 }, () => new Array(other.length + 1).fill(0))
    for (let i = base.length - 1; i >= 0; i--) for (let j = other.length - 1; j >= 0; j--) {
      best[i][j] = Math.max(best[i + 1][j], best[i][j + 1], best[i + 1][j + 1] + likeness(base[i], other[j]))
    }
    const rows = []
    let i = 0
    let j = 0
    while (i < base.length || j < other.length) {
      if (i < base.length && j < other.length && likeness(base[i], other[j]) > 0 && best[i][j] === best[i + 1][j + 1] + likeness(base[i], other[j])) rows.push([base[i++], other[j++]])
      else if (j >= other.length || (i < base.length && best[i][j] === best[i + 1][j])) rows.push([base[i++], null])
      else rows.push([null, other[j++]])
    }
    return rows
  }

  function vote(items) {
    const tally = new Map()
    items.forEach(({ key, weight, value }) => {
      if (!key) return
      const seen = tally.get(key) || { key, weight: 0, count: 0, value, best: weight }
      // 说法相同时留最清楚的那一份：直接读到的，好过推算出来的。
      if (weight > seen.best) { seen.best = weight; seen.value = value }
      seen.weight += weight
      seen.count += 1
      tally.set(key, seen)
    })
    const ranked = [...tally.values()].sort((a, b) => b.weight - a.weight)
    const top = ranked[0]
    return top ? { ...top, clear: ranked.length === 1 || top.weight > ranked[1].weight } : null
  }

  // 商家名是最小的字，常常每一遍错一个不同的字：先选出最多遍同意的长度，再一个字一个字投票。
  // 平票时听第二遍的，那一遍放得最大，笔画最清楚。
  function voteName(reads) {
    const weigh = read => (read.pass === 1 ? 1.1 : 1)
    const whole = vote(reads.map(read => ({ key: read.name, weight: weigh(read) })))
    if (!whole || whole.count > 1) return whole
    const size = vote(reads.map(read => ({ key: String([...read.name].length), weight: weigh(read) })))
    const same = reads.filter(read => [...read.name].length === Number(size.key))
    const key = [...same[0].name].map((_, i) => vote(same.map(read => ({ key: [...read.name][i], weight: weigh(read) }))).key).join('')
    return { key, count: 1 }
  }

  function weighNumbers(order) {
    if (order.issues.includes('mismatch')) return 0.1
    if (order.issues.some(issue => NUMBER_ISSUES.includes(issue))) return 0.4
    // 1% 以内都放行，但真对得上的只差几分钱；差得多的可能有一位读错了。
    const off = Math.abs(order.price * order.quantity - order.total)
    return off <= order.price * 0.01 + order.quantity * 0.005 + 0.01 ? 1 : 0.5
  }

  function combineReads(texts) {
    const reads = texts.map(readBlocks)
    reads.forEach((read, i) => read.forEach(b => { b.pass = i }))
    let groups = (reads[0] || []).map(block => [block])
    reads.slice(1).forEach(read => {
      const heads = groups.map(group => group.find(b => b.ok) || group[0])
      const byHead = new Map(heads.map((head, i) => [head, groups[i]]))
      groups = alignBlocks(heads, read).map(([head, block]) => [...(head ? byHead.get(head) : []), ...(block ? [block] : [])])
    })

    let agreed = true
    const orders = []
    const missed = []
    groups.forEach(group => {
      const usable = group.filter(b => b.ok).map(b => b.order)
      if (!usable.length) { missed.push(group[0].order); return }
      const numbers = vote(usable.map(o => ({ key: money(o), weight: weighNumbers(o), value: o })))
      const dates = vote(group.map(b => b.order).map(o => ({ key: moment(o), weight: o.issues.includes('date-corrected') ? 0.4 : 1, value: o })))
      const names = voteName(group.filter(b => b.order.counterparty).map(b => ({ name: b.order.counterparty, pass: b.pass })))
      const states = vote(group.map(b => b.order).map(o => ({ key: o.status === 'unknown' ? '' : o.status, weight: 1, value: o })))
      const order = {
        ...usable[0], price: numbers.value.price, quantity: numbers.value.quantity, total: numbers.value.total, fiat: numbers.value.fiat,
        date: dates ? dates.value.date : '', time: dates ? dates.value.time : '',
        counterparty: names ? names.key : '', status: states ? states.key : 'unknown',
        issues: numbers.value.issues.filter(issue => NUMBER_ISSUES.includes(issue) || issue === 'not-cny')
      }
      if (!dates) order.issues.push('date-missing')
      else if (!dates.clear || dates.weight < 1) order.issues.push('date-corrected')
      if (!numbers.clear && !order.issues.length) order.issues.push('total-corrected')
      const steady = numbers.count === reads.length && dates && dates.count === reads.length && names && names.count === reads.length
      if (!steady) agreed = false
      orders.push(order)
    })
    return { text: writeOrders(orders, missed), orders, incomplete: missed.length, agreed }
  }

  // 写成一份干净的文字：人能看懂、能改，parseOrders 也能原样读回来。
  function writeOrders(orders, missed) {
    const sides = { buy: '购买', sell: '出售' }
    const states = { done: '交易完成', cancelled: '已取消', pending: '处理中' }
    const marks = new Set(Object.values(MARKS))
    const blocks = orders.map(o => [
      [`${sides[o.side]} ${o.coin}`, states[o.status]].filter(Boolean).join('  '),
      o.date ? `${o.date.replace(/-/g, '/')} ${o.time}` : '日期没读清',
      `价格 ${o.price} ${o.fiat}  金额 ${o.total} ${o.fiat}`,
      `数量 ${o.quantity} ${o.coin}`,
      o.counterparty,
      ...o.issues.map(issue => (issue.endsWith('-computed') ? issue.replace('computed', 'corrected') : issue)).filter(issue => marks.has(issue))
        .map(issue => `请核对${Object.keys(MARKS).find(word => MARKS[word] === issue)}`)
    ].filter(Boolean).join('\n'))
    missed.forEach(o => blocks.push(`${sides[o.side]} ${o.coin}\n这一笔没露全`))
    return blocks.join('\n\n')
  }

  function dayDiff(a, b) {
    const ms = date => Date.UTC(...date.split('-').map((v, i) => (i === 1 ? Number(v) - 1 : Number(v))))
    return Math.round((ms(b) - ms(a)) / 86400000)
  }

  // 把订单对到账本里已有的流水上。老记录大多只记了人民币金额，订单能给它补上
  // 数量、单价和时间 —— 所以同类型、同金额、同一天且还没有数量的，算「补全」而不是新增。
  // 凌晨的订单常被记到前一天，同一天找不到时放宽到前后一天，并标出来让人确认。
  function matchOrders(orders, entries, helpers) {
    const { amountCNY, fxParts } = helpers
    const used = new Set()
    const pool = (entries || []).filter(e => e && (e.type === '入金' || e.type === '出金') && e.date)
    return orders.map(order => {
      const type = order.side === 'buy' ? '入金' : '出金'
      const sameMoney = pool.filter(e => e.type === type && !used.has(e.id) && Math.abs(amountCNY(e) - order.total) <= 0.01)

      const duplicate = sameMoney.find(e => {
        const fx = fxParts(e)
        return fx && e.date === order.date && Math.abs(fx.units - order.quantity) <= 0.01
      })
      if (duplicate) { used.add(duplicate.id); return { order, kind: 'duplicate', entryId: duplicate.id, nearDate: false } }

      const bare = sameMoney.filter(e => !fxParts(e))
      const byTime = list => list.find(e => e.time && e.time === order.time) || list.find(e => !e.time) || list[0]
      let hit = byTime(bare.filter(e => e.date === order.date))
      let nearDate = false
      if (!hit) {
        hit = byTime(bare.filter(e => Math.abs(dayDiff(e.date, order.date)) === 1))
        nearDate = !!hit
      }
      if (hit) { used.add(hit.id); return { order, kind: 'enrich', entryId: hit.id, entryDate: hit.date, nearDate } }
      return { order, kind: 'new', entryId: null, nearDate: false }
    })
  }

  return { combineReads, matchOrders, normalizeText, parseNumber, parseOrders }
})
