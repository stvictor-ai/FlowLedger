const assert = require('node:assert/strict')
const test = require('node:test')
const C2C = require('../js/c2c-import.js')
const Entry = require('../js/entry-engine.js')

// 版式照着交易所 C2C 订单列表，商家名和数字都是虚构的。
// 本地 OCR 的输出：一行里左右两栏挤在一起，头像和徽章变成乱码。
const OCR_TEXT = `
12:18                                  0 全 到
《                           订单                     企 Q
未完成 ”已结束                                        Y
全部     已完成     已取消
出售 USDT                                          交易完成 》
2026/09/12 12:11
价格 6.9 CNY                                            690 CNY
数量 100 USDT
青山不老88 Wo 墨江结贴付                                     区
购买 USDT                                          交易完成 》
2026/09/10 22:31
价格 6.85 CNY                                           800 CNY
数量 116.78 USDT
海上生明月 侈 韦 ”新手友好                           加|
购买 USDT                                          已取消 》
2026/09/09 08:00
价格 6.84 CNY                                           300 CNY
数量 43.85 USDT
一叶知秋、W                                                   四
购买和”~”                           5 >
价格 2            Se            E             _NY
数量 74.62 USDT
`

// 手机「复制截图中的文字」粘贴进来：每段文字各占一行，金额跑到价格后面。
const PASTED_TEXT = `出售 USDT
交易完成
2026/09/12 12:11
价格
6.9 CNY
690 CNY
数量 100 USDT
青山不老88
冻结赔付
购买 USDT
交易完成
2026/09/10 22:31
价格 6.85 CNY
800 CNY
数量 116.78 USDT
海上生明月
新手友好`

test('reads orders out of OCR text, noise and all', () => {
  const { orders, incomplete } = C2C.parseOrders(OCR_TEXT)
  assert.equal(incomplete, 0)
  assert.deepEqual(orders.map(o => [o.side, o.coin, o.date, o.time, o.price, o.quantity, o.total, o.counterparty, o.status]), [
    ['sell', 'USDT', '2026-09-12', '12:11', 6.9, 100, 690, '青山不老88', 'done'],
    ['buy', 'USDT', '2026-09-10', '22:31', 6.85, 116.78, 800, '海上生明月', 'done'],
    ['buy', 'USDT', '2026-09-09', '08:00', 6.84, 43.85, 300, '一叶知秋', 'cancelled']
  ])
  assert.ok(orders.every(o => o.issues.length === 0))
})

test('reads the same orders from pasted text, where every fragment is its own line', () => {
  const { orders } = C2C.parseOrders(PASTED_TEXT)
  assert.deepEqual(orders.map(o => [o.side, o.price, o.quantity, o.total, o.counterparty]), [
    ['sell', 6.9, 100, 690, '青山不老88'],
    ['buy', 6.85, 116.78, 800, '海上生明月']
  ])
})

test('a dropped decimal point is put back when the other two numbers pin it down', () => {
  const { orders } = C2C.parseOrders('出 售 UsDT 交 易 完 成\n2026/09/12 12:11\n价 格 69 CNY 690 CNY\n数 量 100 USDT')
  assert.equal(orders[0].price, 6.9)
  assert.equal(orders[0].coin, 'USDT')
  assert.deepEqual(orders[0].issues, ['price-corrected'])
})

test('numbers that cannot be reconciled are flagged, and a missing one is computed', () => {
  const bad = C2C.parseOrders('购买 USDT 交易完成\n2026/09/12 12:11\n价格 6.9 CNY 500 CNY\n数量 100 USDT').orders[0]
  assert.deepEqual(bad.issues, ['mismatch'])
  const partial = C2C.parseOrders('购买 USDT 交易完成\n2026/09/12 12:11\n价格 6.9 CNY\n数量 100 USDT').orders[0]
  assert.equal(partial.total, 690)
  assert.deepEqual(partial.issues, ['total-computed'])
})

test('an order cut off by the edge of the screenshot is counted, not guessed', () => {
  const result = C2C.parseOrders('购买 USDT 交易完成\n数量 74.62 USDT')
  assert.equal(result.orders.length, 0)
  assert.equal(result.incomplete, 1)
})

test('overlapping screenshots do not import the same order twice', () => {
  const { orders } = C2C.parseOrders(PASTED_TEXT + '\n' + PASTED_TEXT)
  assert.equal(orders.length, 2)
})

test('thousands separators and a comma read as a decimal point', () => {
  assert.equal(C2C.parseNumber('1,200.50'), 1200.5)
  assert.equal(C2C.parseNumber('12,000'), 12000)
  assert.equal(C2C.parseNumber('6,85'), 6.85)
})

test('orders fill in existing CNY-only records instead of duplicating them', () => {
  const { orders } = C2C.parseOrders(PASTED_TEXT + `
购买 USDT 交易完成
2026/09/08 01:54
价格 6.8 CNY 500 CNY
数量 73.53 USDT
购买 USDT 交易完成
2026/09/01 10:00
价格 6.8 CNY 400 CNY
数量 58.82 USDT`)
  const entries = [
    // 只记了人民币的老记录：同类型、同金额、同一天 → 补全
    { id: 'old-sell', type: '出金', date: '2026-09-12', amount: 690, currency: 'CNY' },
    // 已经带数量的 → 重复
    { id: 'done', type: '入金', date: '2026-09-10', time: '22:31', ...Entry.fxFields('入金', { cny: 800, units: 116.78, unit: 'USDT', rate: 6.85 }) },
    // 凌晨的订单被记在了前一天 → 放宽一天，并标出来
    { id: 'late', type: '入金', date: '2026-09-07', amount: 500, currency: 'CNY' },
    // 金额相同但类型不对，不能配
    { id: 'wrong-type', type: '出金', date: '2026-09-01', amount: 400, currency: 'CNY' }
  ]
  const matches = C2C.matchOrders(orders, entries, Entry)
  assert.deepEqual(matches.map(m => [m.kind, m.entryId, m.nearDate]), [
    ['enrich', 'old-sell', false],
    ['duplicate', 'done', false],
    ['enrich', 'late', true],
    ['new', null, false]
  ])
})

test('two same-day orders of the same amount pair with two records, never the same one', () => {
  const text = ['09:00', '21:00'].map(t => `购买 USDT 交易完成\n2026/09/05 ${t}\n价格 6.8 CNY 500 CNY\n数量 73.53 USDT`).join('\n')
  const entries = [
    { id: 'evening', type: '入金', date: '2026-09-05', time: '21:00', amount: 500, currency: 'CNY' },
    { id: 'untimed', type: '入金', date: '2026-09-05', amount: 500, currency: 'CNY' }
  ]
  const matches = C2C.matchOrders(C2C.parseOrders(text).orders, entries, Entry)
  assert.deepEqual(matches.map(m => m.entryId), ['untimed', 'evening'])
})

test('a colon OCR misreads in the time does not drop the order', () => {
  const text = `出售 USDT 交易完成
2026/11/28 21:.05
价格 7.02 CNY 702 CNY
数量 100 USDT
虚构商家甲
购买 USDT 交易完成
2026/11/30 09;40
价格 7.05 CNY 1410 CNY
数量 200 USDT
虚构商家乙`
  const { orders, incomplete } = C2C.parseOrders(text)
  assert.equal(incomplete, 0)
  assert.deepEqual(orders.map(o => [o.date, o.time, o.total]), [['2026-11-28', '21:05', 702], ['2026-11-30', '09:40', 1410]])
})

// 小字截图（比如 Mac 上截的 iPhone 镜像窗口）：日期里的斜杠被认成 7 或 1，「数量」的第二个字认错，
// 年份个别读错。商家名和数字是虚构的，错法照着真实的识别结果。
const SMALL_TEXT = `出售 USDT 交易完成 》
2026712703 18:20
价格 6.4 CNY 640 CNY
数虽 100 USDT
虚构商家丙 冻结赔付
购买 USDT 交易完成 》
2020/12/03 14:10
价格 6.5 CNY 520 CNY
效量 80 USDT
虚构商家丁 新手友好
购买 USDT 已取消 》
2026/12/703 14:05
价格 6.5 CNY 520 CNY
数是 80 USDT
虚构商家戊
购买 USDT 交易完成 》
2026/127/01 21:30
价格 6.6 CNY 330 CNY
数量 50 USDT
虚构商家己`

test('small screenshots: slashes read as 7 or 1, a misread 数量 and a wrong year are repaired and flagged', () => {
  const { orders, incomplete } = C2C.parseOrders(SMALL_TEXT)
  assert.equal(incomplete, 0)
  assert.deepEqual(orders.map(o => [o.side, o.date, o.time, o.quantity, o.status]), [
    ['sell', '2026-12-03', '18:20', 100, 'done'],
    ['buy', '2026-12-03', '14:10', 80, 'done'],
    ['buy', '2026-12-03', '14:05', 80, 'cancelled'],
    ['buy', '2026-12-01', '21:30', 50, 'done']
  ])
  assert.ok(orders[0].issues.includes('date-corrected'))
  assert.ok(orders[1].issues.includes('date-corrected'))
  assert.ok(!orders[3].issues.includes('quantity-computed'))
})

test('a date that could be repaired two ways is left for the owner rather than guessed', () => {
  // 「111711」去掉不同的 1 和 7 能得出 11-11、11-17、11-71…… 不止一种合法日期：订单留着，日期空着等人填。
  const { orders, incomplete } = C2C.parseOrders(`购买 USDT 交易完成
2026111711 09:30
价格 7 CNY 700 CNY
数量 100 USDT`)
  assert.equal(incomplete, 0)
  assert.equal(orders[0].date, '')
  assert.deepEqual(orders[0].issues, ['date-missing'])
})

test('an extra digit in the year does not drop the order', () => {
  const { orders } = C2C.parseOrders(`出售 USDT 交易完成
20206/09/12 12:11
价格 6.9 CNY 690 CNY
数量 100 USDT
购买 USDT 交易完成
2026/09/10 22:31
价格 6.85 CNY 800 CNY
数量 116.79 USDT`)
  assert.deepEqual(orders.map(o => o.date), ['2026-09-12', '2026-09-10'])
  assert.deepEqual(orders[0].issues, ['date-corrected'])
})

test('a thousands comma read as a point never turns 1,500 into 1.5', () => {
  const read = total => C2C.parseOrders(`购买 USDT 交易完成\n2026/09/12 12:11\n价格 6.76 CNY ${total} CNY\n数量 221.89 USDT`).orders[0]
  for (const total of ['1,500', '1.500', '1500']) {
    assert.deepEqual([read(total).price, read(total).total, read(total).issues], [6.76, 1500, []], total)
  }
})

test('zeros read as the letter O are settled by price times quantity', () => {
  const read = total => C2C.parseOrders(`购买 USDT 交易完成\n2026/09/12 12:11\n价格 6.25 CNY ${total} CNY\n数量 80 USDT`).orders[0].total
  assert.equal(read('5OO'), 500)
  assert.equal(read('50O0'), 500)
  assert.equal(read('5O0O'), 500)
})

test('two reads of one screenshot cover for each other', () => {
  const order = (date, total, name) => `购买 USDT 交易完成\n${date}\n价格 6.76 CNY ${total}\n数量 221.89 USDT\n${name}`
  const first = [order('2026/09/12 12:11', 'pp0O CNY', '青山不老88'), order('2026/09/', '1500 CNY', '海上生明月')].join('\n')
  const second = [order('20 /12 12:11', '1,500 CNY', '青山不老88'), order('2026/09/10 22:31', '1500 CNY', '海上生明月')].join('\n')
  const { orders, incomplete, text } = C2C.combineReads([first, second])
  assert.equal(incomplete, 0)
  assert.deepEqual(orders.map(o => [o.date, o.time, o.total, o.counterparty, o.issues.length]), [
    ['2026-09-12', '12:11', 1500, '青山不老88', 0], ['2026-09-10', '22:31', 1500, '海上生明月', 0]
  ])
  // 写回文本框的文字，再读一遍得到同样的订单。
  assert.deepEqual(C2C.parseOrders(text).orders.map(o => [o.date, o.time, o.price, o.quantity, o.total, o.counterparty]),
    orders.map(o => [o.date, o.time, o.price, o.quantity, o.total, o.counterparty]))
})

test('a heading one read missed does not shift the orders after it', () => {
  const order = (day, total) => `购买 USDT 交易完成\n2026/09/${day} 10:00\n价格 6.8 CNY ${total} CNY\n数量 ${(total / 6.8).toFixed(2)} USDT\n虚构商家`
  const all = [order('12', 500), order('11', 600), order('10', 700)]
  const { orders, agreed } = C2C.combineReads([[all[0], all[2]].join('\n'), all.join('\n')])
  assert.deepEqual(orders.map(o => [o.date, o.total]), [['2026-09-12', 500], ['2026-09-11', 600], ['2026-09-10', 700]])
  assert.equal(agreed, false)
})

test('when the reads disagree about a date, the order is flagged and the flag survives the text box', () => {
  const order = day => `购买 USDT 交易完成\n2026/09/${day} 10:00\n价格 6.8 CNY 500 CNY\n数量 73.53 USDT\n虚构商家`
  const { orders, text, agreed } = C2C.combineReads([order('12'), order('17')])
  assert.equal(agreed, false)
  assert.ok(orders[0].issues.includes('date-corrected'))
  assert.ok(C2C.parseOrders(text).orders[0].issues.includes('date-corrected'))
  assert.deepEqual(C2C.combineReads([order('12'), order('17'), order('12')]).orders[0].issues, [])
})

test('a merchant name misread differently each time is put together character by character', () => {
  const order = name => `购买 USDT 交易完成\n2026/09/12 10:00\n价格 6.8 CNY 500 CNY\n数量 73.53 USDT\n${name}`
  // 第一个字两遍读成「青」；第四个字三遍都不同，听放得最大的第二遍。
  const { orders } = C2C.combineReads([order('青山不考'), order('責山不老'), order('青山不孝')])
  assert.equal(orders[0].counterparty, '青山不老')
})
