// i18n.js — Chinese interface for the Technician role.
//
// WHY THIS EXISTS
// Our technicians work in Chinese. Sales and Purchaser keep working in English,
// so this is not a whole-app translation — it switches on only when the phone's
// role (localStorage "om_role") is "tech".
//
// HOW IT WORKS
// app.js rebuilds big chunks of the screen with innerHTML as you use the app, so
// translating once at startup would not be enough. Instead this file watches the
// page and re-translates whatever appears. None of app.js's logic had to change:
// the English text stays the source of truth, and this layer swaps what is shown.
//
// SAFETY RULE — EXACT MATCHES ONLY
// A phrase is translated only when the WHOLE text matches a dictionary entry (or
// one of the anchored patterns below). That is deliberate: part descriptions,
// item codes, company names and customer notes come from AutoCount and from our
// own database, and they must never be altered. They will never match an entry.
//
// TO ADD OR FIX A TRANSLATION
// Add a line to DICT below —  "English exactly as shown": "中文",
// then bump CACHE in sw.js so the phones pick up the new file.

(function () {
  "use strict";

  var ROLE_KEY = "om_role";

  // ---- Dictionary --------------------------------------------------------
  // The left side must match the English on screen EXACTLY, punctuation included.
  var DICT = {
    // ---- Shared / topbar ----
    "Home": "首页",
    "Search": "搜索",
    "Save": "保存",
    "Saved": "已保存",
    "Add": "添加",
    "Done": "完成",
    "Close": "关闭",
    "Got it": "知道了",
    "Loading…": "加载中…",
    // The banner that appears when a new version is waiting for a safe moment.
    "A new version is ready. It will load when you finish what you are doing.":
      "新版本已就绪，完成当前操作后会自动加载。",
    "Load now": "立即加载",
    "Delete this slip": "删除此服务单",
    // The label on what the customer reported, at the top of a machine.
    "Customer reported": "客户反映",

    // ---- Role screen ----
    "Service desk": "服务台",
    "Who is using the app?": "谁在使用本应用？",
    "Sales Staff": "销售人员",
    "Register, close and view slips": "登记、结单、查看服务单",
    "Technician 技术员": "技术员",
    "Technician": "技术员",
    // View Slips' technician filter (26 Oct 2026)
    "All technicians": "全部技术员",
    "No slips for this technician": "此技术员没有服务单",
    "Scan parts onto a service slip": "扫描零件到服务单",
    "Purchaser": "采购员",
    "Slips, parts and purchasing": "服务单、零件与采购",

    // ---- Home ----
    "What would you like to do?": "请选择操作",
    "New Service": "新建服务单",
    "Register a customer's machines": "登记客户的机器",
    "Open Service": "处理服务单",
    "Close Service": "结束服务单",
    "Record DO/CS/INV and close": "记录 DO/CS/INV 并结单",
    "Record the invoice, then collection": "先登记发票，再确认取货",
    "View Slips": "查看服务单",
    "Look up any service slip": "查询任何服务单",
    "Find Part": "查找零件",
    "Check part location and stock": "查看零件位置与库存",
    "Requested Parts": "已申请零件",
    "Parts requested for reordering": "申请补货的零件",
    "Switch role": "切换身份",

    // ---- Find Part ----
    "Parts": "零件",
    "Search by description or part no.": "按名称或零件编号搜索",
    // ---- Purchase orders ----
    // Read by everyone; only the Purchaser can change anything here.
    // ---- Shipments ----
    // The leg of the journey, on the card where both dates sit side by side.
    "Singapore": "新加坡",
    "Shipments": "货运",
    "All suppliers": "所有供应商",
    "Everything on this order is already on a shipment": "此订单的货品已全部安排货运",
    "Hide lines already on a shipment": "隐藏已安排货运的项目",
    "Nothing on it yet": "尚未添加货品",
    "← Shipments": "← 货运",
    "What is on its way, and when it lands": "在途货物及到货日期",
    "Shipment · supplier invoice": "货运 · 供应商发票",
    "On the way": "在途",
    "Invoice, BL or container…": "发票、提单或货柜号…",
    "BL number": "提单号",
    "Container": "货柜号",
    "Purchase orders": "采购订单",
    "ETA Singapore": "预计到新加坡",
    "Destination": "目的地",
    "ETA destination": "预计到目的地",
    "Joo Seng": "Joo Seng",
    "Eunos": "Eunos",
    "Shipped": "已发货",
    "Arrived Singapore": "已到新加坡",
    // "Received" is NOT written here, though a shipment that has arrived is
    // exactly 已收货. The word is spoken for: a machine received at the
    // counter is also "Received", further down, and it is 收件 - and a key
    // written twice takes its last value in silence, so one of the two
    // meanings would have been wrong wherever it appeared. Goods arriving say
    // "Goods received" instead, which has its own entry and its own word.
    "Cancelled": "已取消",
    "What is on it": "货物明细",
    "No shipments": "没有货运记录",
    "Nothing matches": "没有符合的记录",
    "New shipment": "新增货运",
    "Update this shipment": "更新此货运",
    "Purchase Orders": "采购订单",
    // Quotations (23 Oct 2026)
    "Quotations": "报价单",
    "What we have quoted, from AutoCount": "AutoCount 里的报价单",
    "Debtor or quotation no.": "客户或报价单号",
    "Item": "货品",
    "Prince's, QT-2610-037…": "客户名称、QT-2610-037…",
    "Part no. or description…": "零件号或描述…",
    "Not on any quotation": "没有报价单包含此货品",
    "Clear item": "清除货品",
    "Last 3 months": "最近 3 个月",
    "This year": "今年",
    "No quotations match": "没有符合的报价单",
    "No quotations": "没有报价单",
    "No items on this quotation": "此报价单没有货品",
    "Agent": "业务员",
    "More": "更多",
    "← Purchase Orders": "← 采购订单",
    "What is on order and where it is": "已订购的货品及其状态",
    "Purchasing": "采购",
    "Purchase order": "采购订单",
    "Still open": "未完成",
    "All": "全部",
    "Search": "搜索",
    "Supplier": "供应商",
    "Raised": "开单日期",
    "Lines": "项目数",
    "Outstanding": "未到货",
    "Its lines": "订单项目",
    "Status": "状态",
    // Where a purchase order has got to. "Not ordered yet" is kept below it
    // because Iris's own tick - the answer to "Sent to supplier?" - still
    // reads that way, and should.
    "Factory Processing": "工厂处理中",
    "Not ordered yet": "尚未下单",
    "Ordered": "已下单",
    // Where the order has got to, worked out rather than typed in.
    "Progress": "进度",
    "Partially shipped": "部分已发货",
    "Partially received": "部分已收货",
    "some received": "部分已收货",
    // A purchase order whose goods are in. NOT "Received": that word is
    // already taken further down by a machine received at the counter (收件),
    // and the last entry of a duplicated key is the one that wins - so the two
    // meanings are kept as two different English phrases rather than one word
    // that silently means whichever was written last.
    "Goods received": "货已收到",
    "Not on any Purchase Order at the moment.": "目前不在任何采购单上。",
    "Sent to supplier?": "已发给供应商？",
    "Sent to supplier": "已发给供应商",
    "Only the Purchaser can change this.": "只有采购员可以更改。",
    "Reading AutoCount…": "正在读取 AutoCount…",
    "No purchase orders": "没有采购订单",
    "No purchase orders match": "没有符合的采购订单",
    "Outstanding / ordered, read from AutoCount.": "未到货 / 已订购，数据来自 AutoCount。",
    "Outstanding / ordered, read from AutoCount. Where a line has got to is worked out from that and its shipments.":
      "未到货 / 已订购，数据来自 AutoCount。每个项目的进度由此及其货运记录推算得出。",
    "all received": "全部已收到",
    "Purchase orders cannot be read from AutoCount on this server.": "此服务器无法从 AutoCount 读取采购订单。",
    // Find Part asks two questions now: which part, or what is on a shelf.
    "Part": "零件",
    "Location": "位置",
    "Search by location": "按位置搜索",
    "e.g. clutch, carburetor, SZEN 140…": "例如：clutch、carburetor、SZEN 140…",
    "Scan QR Code": "扫描二维码",
    "Point at a QR code": "对准二维码",
    "Stop scanning": "停止扫描",
    "Order more": "申请补货",
    // ---- Signing in ----
    // The first screen anybody sees in the morning, and the one place where
    // not understanding it costs a phone call.
    // "Who is using this phone?" is already translated further down, with the
    // picker it belongs to. One key, one meaning - tools/test-i18n.js refuses
    // a second.
    "← Someone else": "← 换一人",
    "Enter your 6-digit code": "请输入您的 6 位数密码",
    "Choose a 6-digit code. You will use it every time.":
      "请设定 6 位数密码，每次登录都用它",
    // "Checking…" likewise: it is already there for the IPL download strip.
    "Signed in": "已登录",
    "That name and code do not match.": "姓名与密码不符。",
    "Sign out": "登出",
    "Sign out of this device?": "确定要在此设备登出吗？",
    "You will need your 6-digit code to get back in.":
      "下次登录需要再输入您的 6 位数密码。",
    "Signed out. Please sign in again.": "已登出，请重新登录。",
    "The code must be exactly 6 digits.": "密码必须是 6 位数字。",
    "That code is too easy to guess. Pick another.": "这个密码太容易被猜中，请换一个。",

    // ---- A second person to reach about a slip ----
    "Second contact": "第二联络人",
    "Second contact name": "第二联络人姓名",
    "Second contact number": "第二联络人电话",
    "Name — e.g. Ah Meng": "姓名 — 例如：阿明",
    "Number — e.g. 9876 5432": "电话 — 例如：9876 5432",
    "Each person ticked gets the message and the signed PDF straight away. It cannot be unsent.":
      "每位勾选的联络人都会立即收到信息和已签名的 PDF。发出后无法撤回。",

    // ---- Carrying the parts catalogue on the phone ----
    "Checking…": "检查中…",
    "Not on this phone yet": "尚未下载到此手机",
    "Partly downloaded": "已下载部分",
    "Available offline": "可离线使用",
    "Downloading…": "下载中…",
    "Download": "下载",
    "Finish": "继续下载",
    "Check again": "重新检查",
    "Stop": "停止",
    "Download every parts diagram?": "确定要下载全部零件图吗？",
    "About 85 MB. Do this on the office Wi-Fi, not on mobile data. Afterwards the IPL works on site with no signal at all.":
      "约 85 MB。请使用公司 Wi-Fi，不要用手机流量。下载后，即使现场没有信号也能查看零件图。",
    "Every parts diagram is now on this phone": "全部零件图已存入此手机",
    "Stopped. What was downloaded is kept — tap Finish to carry on.":
      "已停止。已下载的内容会保留 — 点击“继续下载”即可接着下载。",

    "Note": "备注",
    "Add this part anyway?": "仍要添加此零件吗？",
    "Part No.": "零件编号",
    "Description": "名称",
    "Location / Shelf": "位置 / 货架",
    "Bal. Qty": "库存数量",
    // On a search result: this part is in the machine's own parts book.
    "This machine": "本机适用",
    // Check Price: what the part has been selling for (15 Oct 2026).
    "Recent sales": "近期销售",
    "Most common price": "最常见价格",
    "No common price": "没有常见价格",
    "last sold at this price": "最近一次以此价格售出",
    "Last sold": "最近售出",
    "Recent sales price": "近期销售价",
    "Recent sales could not be read.": "无法读取近期销售。",
    "Equivalent model": "同款机型适用",
    "Current Qty": "现有数量",
    "Qty Requested": "申请数量",
    "Looking up stock…": "正在查询库存…",
    "No matching parts": "没有符合的零件",
    // The number turned out to name a whole machine. Said plainly, because
    // "no matching parts" reads as "we do not stock it".
    "Not a spare part — this is a machine:": "这不是零件 — 这是一台机器：",
    "Search failed": "搜索失败",
    "Lookup failed": "查询失败",
    "Unit price": "单价",
    "No price — enter one": "无价格 — 请输入",

    // ---- Order-more modal / purchasing ----
    "Order quantity": "申请数量",
    "Remarks": "备注",
    "(optional)": "（可选）",
    "e.g. Customer waiting, urgent": "例如：客户在等，加急",
    "Requester": "申请人",
    "Your name": "你的名字",
    "Submit request": "提交申请",
    "Confirm order": "确认申请",
    "Back": "返回",
    "Enter an order quantity": "请输入申请数量",
    "Enter the requester's name": "请输入申请人姓名",
    "Choose your name from the top bar first": "请先选择您的姓名",

    // ---- IPL (parts diagrams) ----
    // Technicians work off these more than anyone, so the whole screen is here.
    // "IPL" itself stays as it is: it is what the printed books are called and
    // what everyone in the workshop says.
    "Exploded views with live stock": "零件分解图与实时库存",
    "Parts catalogue": "零件目录",
    "Model, brand or machine type…": "型号、品牌或机器类型…",
    "Search models": "搜索型号",
    "Clear search": "清除搜索",
    "Machine type": "机器类型",
    "All": "全部",
    "Recently opened": "最近打开",
    "Change": "更换",
    "Reset": "重置",
    "Find in this figure": "在此图中查找",
    "Part number or description…": "零件编号或名称…",
    "No parts match that.": "没有符合的零件。",
    "Pinch to zoom · drag to move · tap a number": "双指缩放 · 拖动移动 · 点击数字",
    "Pinch to zoom · drag to move · pick a part from the list below": "双指缩放 · 拖动移动 · 从下方列表选择零件",
    "Pinch to zoom · drag to move · the parts tables are pages of their own in this book":
      "双指缩放 · 拖动移动 · 本手册的零件表是独立的页面",
    "Thermal Fogger": "热雾机",
    "Pinch to zoom · tap a number · scanned drawing, a few numbers may not respond":
      "双指缩放 · 点击数字 · 扫描图纸，少数数字可能无反应",
    "No IPLs installed yet": "尚未添加 IPL",
    "Ask John to add one.": "请联系 John 添加。",
    "Try the model number printed on the machine.": "请查看机器上标示的型号。",
    "Couldn't load that IPL": "无法加载该 IPL",
    "Not found in AutoCount under this number.": "在 AutoCount 中找不到此编号。",

    // Machine types. Also used by the filter chips and the chosen-model line,
    // through the patterns further down.
    "Chainsaw": "链锯",
    "Blower": "吹风机",
    "Hedge Trimmer": "绿篱机",
    "Pole Hedge Trimmer": "高枝绿篱机",
    "Brushcutter": "割灌机",
    // The line trimmer, not the brushcutter above it and not the mower below:
    // 割灌机 is the heavy blade-and-harness machine, 草坪机 is a lawn mower,
    // and 打草机 is the one with a nylon head. Worth a second pair of eyes -
    // it is the first of these three words the app has had to choose for
    // itself rather than copy from a machine already in the catalogue.
    "Grass Trimmer": "打草机",
    "Robotic Mower": "智能割草机",
    "Lawn Mower": "草坪机",
    // The Wright Stander, driven standing up (26 Nov 2026).
    "Stand-on Mower": "站立式割草机",
    "No reply from the server. Tap Register again - if the slip was already saved, you will get the same slip, not a second one.":
      "服务器没有回应。请再按一次登记 - 如果服务单已保存，只会显示同一张单，不会再开一张。",
    "Cash Sales": "现金销售",
    "AutoCount customer": "AutoCount 客户",
    "Checking AutoCount…": "正在查 AutoCount…",
    "AutoCount customers have this name - pick one below": "个 AutoCount 客户同名 - 请在下面选一个",
    "Not an AutoCount customer - the Sales Order will go to": "不是 AutoCount 客户 - 销售单会开到",
    "On Cash Sales, but this is AutoCount customer": "目前是现金销售，但这是 AutoCount 客户",
    "Not linked yet - tap the customer below, or the Sales Order will go to": "还没连接客户 - 请点下面的客户，否则销售单会开到",
    "Link": "连接",
    "Sales Orders go to": "销售单开到",
    "Power Cutter": "切割机",
    "Outboard": "舷外机",
    "Engine": "发动机",
    "Other": "其他",
    "Request submitted": "申请已提交",
    // Changing your own request from Order more (3 Nov 2026).
    "Change my request": "修改我的申请",
    "Cancel my request": "取消我的申请",
    "Cancel my request?": "取消我的申请？",
    "Save change": "保存修改",
    "Confirm change": "确认修改",
    "Request changed": "申请已修改",
    "Request cancelled": "申请已取消",
    "The purchaser will no longer see it.": "采购员将不会再看到这个申请。",
    "Mark ordered": "标记为已订购",
    "Marked as ordered": "已标记为已订购",
    "Purchasing": "采购",
    "Requested parts": "已申请零件",
    "Loading requests…": "正在加载申请…",
    "No parts have been requested": "目前没有零件申请",

    // ---- Open Service (slip list) ----
    "Open service": "处理服务单",
    "Pick a service slip": "选择服务单",
    "Slip number or company…": "服务单号或公司名称…",
    "Loading slips…": "正在加载服务单…",
    "No open slips": "没有待处理的服务单",
    "No slips match": "没有符合的服务单",
    "No matching slips": "没有符合的服务单",
    "No slips yet": "暂无服务单",
    "Keep typing to narrow results…": "继续输入以缩小范围…",

    // ---- Slip detail ----
    // Shortened when it moved into the header beside Home.
    "← Slips": "← 服务单",
    "Machines — tap one to work on it": "机器 — 点击一台开始作业",
    "Need to Quote": "需要报价",
    "Quote all machines": "全部机器一起报价",
    "Quote the rest too": "其余机器也要报价",
    "Waiting to quote": "等待报价",
    "Quoted": "已报价",
    // Need to Quote's two sections (11 Nov 2026).
    "To quote": "待报价",
    "quoted": "报价于",
    "Mark as Quoted": "标记为已报价",
    "No quote needed": "无需报价",
    "Slip total": "服务单总额",
    "Create Sales Order": "生成销售订单",
    "Need Repair": "需要维修",
    "Machine total": "机器总额",
    "Machine total (bef. GST)": "机器总额（未含消费税）",
    "Machine total (w/ GST)": "机器总额（含消费税）",
    "w/ GST": "含消费税",
    "No quote needed — carry on": "无需报价 — 请继续",
    "Continuing without quote": "继续，无需报价",
    "Marked: Need to Quote": "已标记：需要报价",
    "Marked: Quoted": "已标记：已报价",
    // A quote that has gone to the customer: nobody in the workshop can do
    // anything until they answer, which is what this has to say.
    "Waiting on Customer": "等待客户回复",
    "Waiting on customer": "等待客户回复",
    "Marked as quoted": "已标记为已报价",

    // ---- Asking before anything moves ----
    // John's, 28 Sep 2026: a technician pressing the wrong button should not be
    // able to change a machine without being asked first. Built a line at a
    // time in app.js, so each line is its own entry here.
    "Change this machine's status?": "确定要更改这台机器的状态吗？",
    "Change every machine on this service request?": "确定要更改此服务单上的所有机器吗？",
    "Save this machine?": "确定要保存这台机器吗？",
    "Save these parts?": "确定要保存这些零件吗？",
    "Record where this machine went?": "确定要记录这台机器的去向吗？",
    // "Now" and "Change to" are not repeated here: the part-location box
    // already has both, saying exactly this, and the i18n test refuses a key
    // that appears twice - two entries drift, and the second one wins silently.
    "It will also be marked as Repaired.": "这台机器也将被标记为已修好。",
    "Nothing has been recorded on it yet.": "这台机器还没有任何记录。",
    "part": "个零件",
    "parts": "个零件",
    "a labour charge": "工时费",
    "a repair note": "维修说明",
    // Why a technician's buttons went away, said where they would look for
    // them. Not an error - the machine is fine, this is simply not their call.
    "Only Sales and Admin can change this. Tap 报价 to ask for it.":
      "只有销售和管理员可以更改。请点击「报价」提出申请。",
    // The toast when a machine goes back to being worked on - the customer
    // said go ahead, no quote was needed, or somebody took back a finished
    // tick. It used to say 已确认维修 for all three. John's, 28 Sep 2026.
    "Marked In Progress": "已标记为进行中",

    // ---- How long something has been sitting ----
    // The lists say the age of a slip and how long a machine has been waiting
    // on Sales. Whole phrases, not words glued together: "20 days" is "20 天"
    // and "Waiting 20 days" is "已等待 20 天", and building either from parts
    // gets the order wrong. The numbered ones are patterns further down.
    "today": "今天",
    "1 day": "1 天",
    "Waiting since today": "今天送来",
    "Waiting 1 day": "已等待 1 天",
    // The warning before a machine goes to Sales with nothing on it.
    "Send for quoting with nothing recorded?": "这台机器没有任何记录，确定要送去报价吗？",
    "Sales will have no parts, no labour and no note to price.":
      "销售将没有零件、工时或维修说明可以报价。",

    // ---- Machine modal ----
    "Machine": "机器",
    // The second header line on the machine screen: who is on it, and when the
    // machine came in.
    "Tech": "技术员",
    "Received": "收件",
    // What Sales came back with. The technician acts on this, so it is the one
    // set of strings here that must not be ambiguous.
    "Go ahead and repair": "可以维修",
    "The customer has confirmed this repair.": "客户已确认维修。",
    "Do not repair — condemned": "不要维修 — 已报废",
    "The customer does not want this machine repaired. Stop work on it.": "客户不维修这台机器。请停止作业。",
    "Repair": "维修",
    "Condemn": "报废",
    // KEPT FOR THE OLD CACHE. Nothing produces this any more - TO_REPAIR reads
    // "In Progress" since 28 Sep 2026 - but a phone runs its cached copy of the
    // app until its second open, so for a shift after a deploy this is still
    // being asked for. Delete it once nobody is on v339.
    "Repair confirmed": "已确认维修",
    "Condemned": "已报废",
    "Tell me what the customer said": "客户回复时通知我",
    // The title on the home screen's notifications row for Sales, Purchaser
    // and Admin. The technicians' one is the line above.
    "Tell me when a repair is ready to quote": "有维修可以报价时通知我",
    "Notifications": "通知",
    // How many other phones are being told. Its own span in app.js, so it
    // can be seen here at all - glued to the sentence before it, nothing
    // matched and the whole line stayed English.
    "no devices are being notified yet": "目前没有设备会收到通知",
    "Blocked on this device — this can only be undone in the phone's own settings":
      "本机已禁止通知 — 只能在手机设置中恢复",
    "Notify this device when Sales confirm a repair or condemn a machine": "销售确认维修或报废时通知本机",
    "On for this device": "本机已开启",
    "Turn on": "开启",
    "Turn off": "关闭",
    "This machine has not been sent for quoting.": "这台机器尚未送去报价。",
    "Send this machine for quoting": "把这台机器送去报价",
    "Send for quoting again": "再次送去报价",
    "Undo — still repairing": "撤销 — 仍在维修",
    "Sales have been told about this machine.": "已通知销售这台机器。",
    "Already sent to the customer.": "已发送给客户。",
    "Sent for quoting": "已送去报价",
    "Taken back": "已撤销",

    // ---- Moving a machine along ----
    // One machine, one state. These are the buttons a technician sees, and the
    // answer Sales bring back from the customer.
    "Quoted; waiting for their answer.": "已报价；等待客户回复。",
    "Carry on with the repair.": "可以继续维修。",
    "Undo — no quote needed": "撤销 — 无需报价",
    "Mark as quoted": "标记为已报价",
    "They said go ahead": "客户同意维修",
    "They said no — condemn": "客户不修 — 报废",
    // 报价 on its own, the technicians' own word - asked for 28 Sep 2026.
    // The longer "把这台机器送去报价" labelled a button nobody could find.
    "Send for quoting": "报价",
    "Proceed with repair": "继续维修",
    "Repair it after all": "还是维修这台",
    "Still here — record where it goes before the slip can close.": "机器仍在店内 — 结单前请记录去向。",
    // Where a condemned machine went. The slip will not close until this is
    // answered, so it is asked plainly.
    "What happened to it?": "这台机器怎么处理？",
    "Where did it go?": "机器去向？",
    "Recorded:": "已记录：",
    "Not yet collected": "尚未取回",
    "Customer collected it": "客户已取回",
    "Customer collected": "客户已取回",
    "We disposed of it": "我们已处理掉",
    "Disposed of": "已处理掉",
    "Condemned — technician notified": "已报废 — 已通知技工",
    "Repair confirmed — technician notified": "已确认维修 — 已通知技工",
    "Quoted — waiting on the customer": "已报价 — 等待客户回复",
    "Hold off until they say yes or no.": "请等客户答复后再动手。",
    "Quoted by": "报价：",
    "Quote before repairing this one": "这台机器维修前先报价",
    "Sales are told as soon as the slip is registered.": "服务单一开出，销售就会收到通知。",
    "Quote first": "先报价",
    "Recently looked up": "最近查看",
    // The diesel shortcut on Bulk Order.
    // Printing the work onto the paper slip the workshop still keeps.
    "Print for the paper slip": "打印贴到纸质服务单",
    "Pick the machines to print. Parts, labour and totals are included.": "选择要打印的机器，包含零件、工时和金额。",
    "Make the printout": "生成打印件",
    "Nothing recorded yet": "尚未录入",
    "Preparing…": "准备中…",
    "Pick at least one machine.": "请至少选择一台机器。",
    "Could not make the printout": "无法生成打印件",
    "Order Diesel": "订购柴油",
    "Tap again to send": "再按一次发送",
    "Sending…": "发送中…",
    "Diesel order sent to the purchaser": "柴油订单已发送给采购",
    "Select your name…": "选择你的名字…",
    "Pick your name first": "请先选择你的名字",
    "Upload photos": "上传照片",
    "Type code": "手动输入",
    "Take a photo of each barcode, then upload them all at once.": "为每个条码拍一张照片，然后一次全部上传。",
    "📷 Upload barcode photos": "📷 上传条码照片",
    "Point at a barcode — tap the view to focus": "对准条码 — 点击画面对焦",
    "Camera blocked — switch to Type code": "相机被阻止 — 请改用手动输入",
    "Camera not ready": "相机未就绪",
    "Restart camera": "重启相机",
    // Shortened when it moved onto the status line beside the camera hint.
    "Restart": "重启",
    "Part number or barcode": "零件编号或条码",
    "e.g. 525IB": "例如：525IB",
    "Parts on this machine": "本机器的零件",

    // ---- Adding a part: the popup, and what a machine is waiting for ----
    // Everything below arrived with the new repair sheet in Sep 2026 and was
    // English on a screen the technicians use all day. The walker matches one
    // TEXT NODE at a time, so "<b>No stock</b>This part cannot..." is two
    // entries, not one, and "<b>6</b> in stock" needs only the tail.
    "← Back to search": "← 返回搜索",
    "Back to search": "返回搜索",
    "Checking stock…": "正在查询库存…",
    "Stock could not be checked for this part.": "无法查询此零件的库存。",
    "No stock": "没有库存",
    "None on the shelf. It can still go on the machine.": "库存为零。仍可以加入本机器。",
    "in stock": "有库存",
    "Add to this machine": "加入本机器",
    "Add and order it": "加入并下单",
    "Add without ordering": "只加入，不下单",
    "Added and ordered": "已添加并下单",
    "Added, but the order could not be raised.": "已添加，但未能下单。",
    "Order it": "下单",
    "Ordered": "已下单",
    "That part was not added — the catalogue did not accept the code. Nothing has changed.":
      "未能添加此零件 — 系统不接受此编号。没有任何改动。",
    "That part could not be added.": "未能添加此零件。",
    "That part could not be ordered.": "未能下单。",
    "Open a machine first": "请先选择机器",

    // The machine is short of something and is held until it turns up.

    // The customer signing, in person, that a machine is beyond repair.
    "Customer signature needed": "需要客户签名",
    "Signed for condemning": "已签名报废",
    // Put back together for the customer (11 Dec 2026).
    "Customer wants it put back together": "客户要我们装回去",
    "Charge $20 labour on the Sales Order": "销售单收 $20 工钱",
    "Customer is taking it back": "客户要取回",
    "Customer wants it put back together?": "客户要装回去取回吗？",
    "Charge $20 labour to put this machine back together? It goes on the Sales Order.":
      "收取 $20 工钱把这台机器装回去？会加到销售单上。",
    "Take off the $20 put-back-together charge?": "取消 $20 装回费用？",
    "Undo": "撤销",
    "The customer signs in person to confirm they want this machine condemned. Needed before the slip closes, unless we dispose of it.":
      "客户须本人签名确认同意报废本机器。除非由我们处理掉，否则结单前必须签名。",
    // A condemned machine WE disposed of needs no signature (1 Oct 2026).
    "No signature needed": "无需签名",
    "We disposed of it, so the slip can close without a signature.": "已由我们处理掉，服务单无需签名即可结单。",
    "Needed only if the customer collects it.": "仅在客户取回时需要签名。",
    "The customer has signed to confirm this machine is beyond repair.":
      "客户已签名确认本机器无法维修。",
    "Take the signature": "请客户签名",
    "Sign again": "重新签名",
    "Customer signature — condemning": "客户签名 — 报废",
    "Signed": "已签名",
    "Ask the customer to sign first": "请先请客户签名",
    "That signature could not be saved": "未能保存签名",
    "That could not be changed": "未能修改",
    "Scan or type a part to add it to this machine.": "扫描或输入零件编号，添加到本机器。",
    "Tap “Add a part” below.": "点击下方“添加零件”。",
    "No parts yet": "暂无零件",
    // ---- Fogger tubes ----
    // Cut to length from a roll, so the technician picks a type and a number of
    // pieces and the app works out the fraction of a roll.
    "Fogger tubes": "喷雾机喉管",
    "Cut from a roll — tap one, then say how many pieces": "从整卷剪裁 — 点选一款，再输入数量",

    // ---- Common jobs ----
    // The heading and the price caption, but NOT the job titles themselves.
    //
    // "Welding", "Change Engine Oil", "Service Carburetor & Labour" and
    // "Yellow Fuel Pipe" are the DESCRIPTIONS of the lines those buttons add -
    // the same text, stored on the slip and keyed into AutoCount. This
    // dictionary matches whole strings, so an entry for "Welding" would
    // rewrite the line as well as the button, and the Sales Order screen is
    // where somebody reads a line off and types it in. That is the one rule
    // this file is built on: what comes from the catalogue or goes back to
    // it is never altered.
    // ---- Parts that belong to the slip, not to a machine ----
    // "Additional parts" itself is DELIBERATELY ABSENT, and must stay absent.
    // It is the heading of a block on the Sales Order and on the customer's
    // quotation, and the Sales Order screen - the one that says "key these
    // rows into AutoCount in this order" - is not excluded from translation.
    // An entry here would rewrite the line as well as the button, and a
    // technician would key Chinese into the accounts. Same reason "Welding"
    // and "Change Engine Oil" are missing: what goes onto a document is never
    // altered. Everything below is screen furniture and safe.
    "Not fitted to any machine — sold with the repair": "不属于任何机器 — 随维修一起售出",
    "Note": "备注",
    "staff only — not shown to the customer": "仅供内部 — 不会显示给客户",
    "e.g. Ah Seng to confirm price before ordering": "例如：订货前请阿成确认价格",
    "Parts on this slip": "此服务单的零件",
    "Additional parts total": "额外零件总额",
    "Scan or type a part to add it to this slip.": "扫描或输入零件编号，加入此服务单。",
    "All already on a Sales Order": "已全部列入销售订单",
    "Everything on this slip is already on a Sales Order.": "此服务单的所有项目均已列入销售订单。",
    "Include the additional parts": "在报价单中包含额外零件",
    "Pick at least one machine or the additional parts.": "请至少选择一台机器或额外零件。",

    // ---- Asking before anything reaches a customer ----
    // See confirmAction() in app.js. A technician reads this app in Chinese,
    // and a safety question somebody cannot read is one they tap through -
    // which is the thing it was added to stop.
    "Send this slip to the customer?": "确定要把这张服务单发给客户吗？",
    "They get the message and the signed PDF straight away. It cannot be unsent.":
      "客户会立即收到信息和已签名的 PDF。发出后无法撤回。",
    "Send on WhatsApp": "用 WhatsApp 发送",
    "Open a WhatsApp chat with this customer?": "确定要开启这位客户的 WhatsApp 对话吗？",
    // Two keys because the Drive sentence is tacked on to the first one before
    // it reaches the page, and this dictionary matches whole lines.
    "Nothing is sent yet — WhatsApp opens with the message ready and you press send there.":
      "目前还没有发送任何东西 — WhatsApp 会带着写好的信息打开，由您在那里按发送。",
    "Nothing is sent yet — WhatsApp opens with the message ready and you press send there. It does file this slip in Drive and put a link to it in the message, which anyone holding that link can open.":
      "目前还没有发送任何东西 — WhatsApp 会带着写好的信息打开，由您在那里按发送。"
      + "但它会把这张服务单存入 Drive，并在信息中附上链接，任何拿到该链接的人都能打开。",

    "Common jobs": "常用工序",
    "Tap one to add it to this machine": "点选即可加入此机器",
    "no charge": "不收费",
    "How many pieces?": "需要多少条？",
    "Or type a number": "或输入数量",
    "Add to machine": "加入机器",
    "Labour Charge": "人工费",
    "(technician time, on top of parts)": "（技术员工时，另加于零件）",
    "Repair comment": "维修说明",
    "(what was wrong, what was done)": "（问题是什么，做了什么）",
    "e.g. Carburettor clogged — cleaned and replaced fuel line.": "例如：化油器堵塞 — 已清洗并更换油管。",
    "Not saved yet — tap Save below": "尚未保存 — 请点击下方保存",
    "Line total": "小计",
    "Remove part": "移除零件",
    "Increase quantity": "增加数量",
    "Decrease quantity": "减少数量",

    // ---- View slips ----
    "View slips": "查看服务单",
    "Look up a service slip": "查询服务单",
    "Select any slip to see its full details.": "选择任何服务单查看完整内容。",
    "Service slip": "服务单",
    "Service Slip": "服务单",
    "No parts recorded.": "未记录零件。",
    "Closed with:": "结单编号：",
    "Share slip (PDF)": "分享服务单（PDF）",
    "View Sales Order": "查看销售订单",
    // "Sales Order" itself is written once, further down, as 销售单 - it used
    // to be here as well with a different word, and only the later of the two
    // ever applied. One key, one answer.
    "Order total": "订单总额",
    "Item Code": "货品编号",
    "Qty": "数量",
    "Price": "单价",
    "Amount": "金额",
    "SubTotal": "小计",
    "No sales order for this slip yet.": "此服务单尚无销售订单。",
    "Machines received:": "收到的机器：",
    "Contact No.": "联络电话",
    "Check & Service for all": "全部检查与保养",
    // The other two common requests, and the banner a technician meets on a
    // machine whose customer asked for a quote.
    "Repair only — do not service": "只维修 — 不做保养",
    // The tickbox, shortened at John's request on 15 Sep 2026. The longer
    // sentence is kept because the technician's banner and the slip badge
    // still use it.
    "Quote First": "先报价",
    "Customer wants a quote first": "客户要求先报价",
    "Add the parts and labour, then send it for quoting.": "先录入零件和工时，然后送去报价。",
    "Quote first": "先报价",
    "has comment": "有维修说明",

    // ---- Statuses (STATUS_LABEL in app.js) ----
    "Open": "待处理",
    "In Progress": "进行中",
    "All Repaired": "全部修好",
    // The technician saying a machine is finished. "全部修好" is the whole
    // slip; this is one machine, and the status a slip reaches when every
    // machine on it has been ticked.
    "Repaired": "已修好",
    // The Sales Order number, at the top of a slip.
    "Sales Order": "销售单",
    "Sales Orders": "销售单",
    "no DO/CS/INV yet": "尚无 DO/CS/INV",
    // Alternative parts (22 Oct 2026).
    "Out of stock - alternative:": "缺货 - 替代零件：",
    "Use the alternative instead": "改用替代零件",
    "If out of stock, use": "缺货时改用",
    "Add an alternative part": "添加替代零件",
    // A replacement recorded in a parts book, listed with them (27 Oct 2026).
    "From parts book": "来自零件图册",
    // An AutoCount Item Package (27 Oct 2026).
    "Package": "配套组合",
    // Engines and other U-coded units in the technicians' pickers (5 Nov 2026).
    "Unit": "整机",
    "Engines and machine units": "发动机和整机",
    // One quote per change (6 Nov 2026): the reason the quote button is grey.
    "Quoted and approved - nothing has changed since. Add a part or change a price to quote it again.":
      "已报价并获客户同意，之后没有任何更改。添加零件或更改价格后才能再次报价。",
    "Another alternative": "再添加替代零件",
    "Alternative part": "替代零件",
    "Alternative recorded": "已记录替代零件",
    "Alternative removed": "已删除替代零件",
    "Offered to everyone, technicians included, whenever this part is out of stock.": "此零件缺货时，所有人（包括技术员）都会看到替代零件。",
    "None yet.": "暂无。",
    // The customer says the repair costs too much. Technicians can record
    // it themselves now, so it needs to read in Chinese too.
    "Too expensive — condemn": "维修费过高 — 报废",
    // The end of a slip: order raised here, keyed into AutoCount by sales,
    // then collected and paid for.
    "Partial SO": "部分开单",
    "SO Created": "已开销售单",
    "Invoice Created": "已开发票",
    "Collected & Closed": "已取货结单",
    // Reopening a machine for another repair (8 Oct 2026).
    "Reopen for another repair?": "重新维修这台机器？",
    "What's wrong now?": "现在有什么问题？",
    "Send it to": "转到",
    "Reopen": "重新维修",
    "Reopen machine": "重新维修",
    "Found a problem? Reopen": "发现问题？重新维修",
    "Reopened": "已重新打开维修",
    "Reopened for another repair": "重新打开，再次维修",
    "Was on": "原销售单",
    "Machine reopened": "已重新打开维修",
    "Could not reopen it": "无法重新打开",
    "e.g. Hard to start when hot": "例如：热机难启动",
    "Its parts and labour stay on it and can be edited. The new SO will carry both repairs.": "原有零件和人工费保留，可以修改。新销售单将包括两次维修。",
    "The old one is left as it is:": "旧单据保持不变：",
    "Its condemned note is cleared and it comes off its SO; the new SO will charge for the repair. The customer's condemn signature stays on record.": "报废备注将被清除，并从原销售单移除；新销售单将收取维修费用。客户的报废签名仍保留记录。",
    "Was condemned": "曾报废",
    // Send Quotation, English for a Chinese comment (12 Oct 2026).
    "Technician wrote": "技术员备注",
    "English for the quotation": "报价单英文备注",
    "The technician changed the comment - check the English": "技术员已修改备注 - 请检查英文",
    "Left empty, the comment is left off the quotation": "留空则报价单上不显示备注",
    "The technician changed the comment since the English was typed. Send with this English?": "输入英文后技术员修改了备注。仍用这段英文发送吗？",
    "Finish a service slip": "完结服务单",
    "Record DO/CS/INV number": "登记 DO/CS/INV 号码",
    "Correct the number": "修正号码",
    // Closing is asked for twice, so both the question and the way out of it
    // have to read properly.
    "Yes, close this slip": "是的，结单",
    // Closing with no invoice at all (27 Oct 2026): checked, nothing wrong,
    // nothing charged, handed back.
    "Close without invoice": "不开发票结单",
    "Yes, close without invoice": "是的，不开发票结单",
    "Invoice": "发票",
    "None – not charged": "无 – 不收费",
    "Recorded but will not be billed:": "已记录但不会收费：",
    "Slip parts": "服务单零件",
    "Closed without invoice": "已结单（无发票）",
    // Creating a Sales Order with items still at $0 (29 Oct 2026).
    "Some items have no price": "有零件还没有价格",
    "The Sales Order will charge $0 for them.": "销售单上这些零件会以 $0 收费。",
    "OK creates it anyway. Cancel goes back so you can enter the prices.": "按确定仍然开单。按取消返回去填写价格。",
    "1 item has no price yet.": "有 1 个零件还没有价格。",
    // The customer took it back before any work (28 Oct 2026).
    "Close – customer took it back": "结单 – 客户已取回",
    "Closed – customer took it back": "已结单 – 客户已取回",
    "Close this slip without servicing?": "不维修直接结单？",
    "1 machine goes back to the customer as it came in.": "1 台机器原样退还给客户。",
    "machines go back to the customer as they came in.": "台机器原样退还给客户。",
    "No Sales Order, no invoice.": "不开销售单，不开发票。",
    "Note (optional) - why did they take it back?": "备注（可选）- 客户为什么取回？",
    // ...and a slip whose Sales Orders are all $0 (slip 00030).
    "None": "无",
    "at $0": "金额 $0",
    "Every Sales Order on this slip is $0. No invoice is needed, so you can close it without one.":
      "这张服务单的销售单都是 $0，不需要开发票，可以直接结单。",
    "The Sales Order stays open in AutoCount. Close or cancel it there if you don't want it on the list.":
      "销售单在 AutoCount 里仍然是未结状态。如不想留在列表上，请在 AutoCount 里关闭或取消。",
    "The Sales Orders stay open in AutoCount. Close or cancel them there if you don't want them on the list.":
      "这些销售单在 AutoCount 里仍然是未结状态。如不想留在列表上，请在 AutoCount 里关闭或取消。",
    "No Sales Order on this slip. If the customer is being charged, create the Sales Order first. If not, close it without an invoice.":
      "这张服务单没有销售单。如果要向客户收费，请先开销售单；如果不收费，可以不开发票直接结单。",
    "If nothing on the slip is charged, sales can close it without an invoice.":
      "如果这张服务单没有任何收费，销售部可以不开发票直接结单。",
    "Not yet — go back": "还没有 — 返回",
    "Closing is final. The slip leaves every list, and its parts can no longer be changed.":
      "结单后无法撤销。此单将从所有列表中移除，零件也不能再更改。",
    "Slip": "服务单",
    "Customer": "客户",
    "Machines": "机器",
    "Invoiced with": "开单号码",
    "Pick a slip to close.": "请选择要结单的服务单。",
    "Pick a slip first.": "请先选择服务单。",
    // Pressing Save on a machine is what marks it repaired.
    "Saved · marked as Repaired": "已保存 · 已标记为已修好",
    // Free of charge (9 Oct 2026). The SO wording itself stays English.
    "Free of charge (FOC)?": "免费维修（FOC）？",
    "No parts, labour or note on this machine.": "这台机器没有零件、人工费或备注。",
    "No charge on this machine - it comes to $0.": "这台机器没有收费，总额 $0。",
    "It will be marked as Repaired, free of charge.": "将标记为已修好，免费。",
    "The Sales Order will say \"*No servicing (FOC)\".": "销售单上会写 “*No servicing (FOC)”。",
    "The Sales Order will add \"*FOC\" under the note.": "销售单会在备注下加上 “*FOC”。",
    "Saved · repaired, free of charge": "已保存 · 已修好（免费）",
    "Free of charge — goes on at $0": "免费 — 以 $0 开单",
    // ---- The three Save buttons ----
    // John, 30 Sep 2026: short enough to fit on one line of a phone, and
    // meaning exactly what the English says. 未完成 is "not finished", 已修好
    // is the same word the status pill uses, 送去报价 is "send for quotation".
    "Save – not done yet": "保存 · 未完成",
    "Save – fully repaired": "保存 · 已修好",
    "Save – send for quotation": "保存 · 送去报价",
    // Sent for quotation, already repaired? (John, 10 Dec 2026)
    "Is this machine already repaired?": "这台机器已经修好了吗？",
    "Yes": "是",
    "No": "否",
    "Yes: when the customer agrees, it is marked Repaired and Sales create the Sales Order. No: the technician is told when the customer agrees.":
      "是：客户同意后，会标记为已修好，由销售开销售单。否：客户同意后会通知技术员。",
    "Already repaired. When the customer agrees it is marked Repaired, and Sales create the Sales Order.":
      "已经修好。客户同意后会标记为已修好，由销售开销售单。",
    // Save - No Problem (John, 9 Dec 2026): checked, nothing wrong.
    "Save – No Problem": "保存 · 没有问题",
    "Save with no problem found?": "确定保存为没有问题？",
    "No problem found - free of charge. The customer signs in the app when they collect it.":
      "没有问题 - 免费。客户取机时在 app 上签名。",
    "Saved · no problem found": "已保存 · 没有问题",
    "No problem found": "没有问题",
    "Save - No Problem is only for a machine with no parts or labour on it.":
      "“保存 · 没有问题”只适用于没有零件或人工费的机器。",
    "No problem found - the customer signs when they collect": "没有问题 - 客户取机时签名",
    "Customer signature — collection": "客户签名 — 取机",
    "By signing, the customer confirms they have collected": "客户签名确认已取回",
    "No problem was found and nothing was charged.": "检查后没有问题，不收费。",
    "Save and keep it in progress?": "确定保存，并保持进行中？",
    "Save and mark it fully repaired?": "确定保存，并标记为已修好？",
    "Save and send it for quotation?": "确定保存，并送去报价？",
    "It stays In Progress - nobody is told.": "机器保持进行中，不会通知任何人。",
    "Sales will be told there is a machine to price.": "将通知销售有机器需要报价。",
    "Saved · not done yet": "已保存 · 未完成",
    "Saved · sent for quotation": "已保存 · 已送去报价",
    "Customer wants a quote first - send it for quotation, and mark it repaired once they have said yes.":
      "客户要求先报价 — 请先送去报价，客户同意后再标记已修好。",
    "Already on a Sales Order - only the parts can change.": "已在销售订单上 — 只能修改零件。",
    "Condemned - Sales can put it back to repair.": "已报废 — 销售可以改回维修。",
    "Only Sales and Admin can change this. The Save buttons below are yours.":
      "只有销售和管理员可以更改。下面的保存按钮是你的。",
    // ---- Collecting, machine by machine ----
    "Collected?": "已收回？",
    // ---- Collected, and what a collected machine is called (1 Oct 2026) ----
    "Repaired – With Customer": "已修好 · 客户已取回",
    // On a Sales Order (4 Nov 2026). "SO" as the technicians say it (John).
    "Repaired – SO Created": "已修好 · 已开SO",
    "Condemned – SO Created": "已报废 · 已开SO",
    "Collected by the customer?": "客户已取回吗？",
    "Mark ticked as collected": "将勾选的标记为已取回",
    "Mark these machines as collected by the customer?": "确定将这些机器标记为客户已取回吗？",
    "Tick the machines the customer is taking.": "请勾选客户要取回的机器。",
    "1 machine collected": "1 台机器已取回",
    // ---- A slip at a glance (Close Service, 1 Oct 2026) ----
    "Show repair details": "显示维修详情",
    "Hide repair details": "隐藏维修详情",
    "Technician's comment": "技术员备注",
    "Parts changed": "已更换零件",
    "Parts quoted, not changed": "已报价零件（未更换）",
    "Parts listed so far": "目前列出的零件",
    "Why condemned": "报废原因",
    "Not recorded": "没有记录",
    "With customer": "客户已取回",
    "Still here": "还在这里",
    "No contact recorded": "没有联络人记录",
    "The buttons on every machine sheet": "每张机器维修单上的按钮",
    // ---- Condemned with no Sales Order (Close Service, 1 Oct 2026) ----
    "Condemned, no Sales Order": "已报废，无销售单",
    "Not signed yet": "客户未签名",
    "Take the customer's signature under View Slips before closing.": "结单前，请在「查看服务单」中让客户签名。",
    "The customer's signature is needed before closing.": "结单前需要客户签名。",
    "Record where this condemned machine went?": "记录这台报废机器的去向？",
    "Ready to close": "可结单",
    "No Sales Order": "无销售单",
    // ---- Orders: supplier filter (1 Oct 2026) ----
    "Mark as Ordered": "标记为已下单",
    // Common jobs editor: the code picked from AutoCount (1 Oct 2026).
    "Item code — pick it from AutoCount": "物料编号 — 从 AutoCount 中选择",
    "Pick the item code from the AutoCount list.": "请从 AutoCount 列表中选择物料编号。",
    "Searching…": "搜索中…",
    // The paper booklet's slip number (1 Oct 2026).
    "Physical SS": "纸本服务单号",
    // Close Service status chips (2 Oct 2026).
    "No slips under this filter": "此筛选下没有服务单",
    // View Slips (6 Oct 2026): chips, activity.
    "Found under:": "在以下筛选中：",
    "Active": "进行中",
    "Need quote": "需要报价",
    "SO / Invoiced": "已开销售单 / 已开发票",
    "Activity": "记录",
    "Last change": "最近变更",
    "Steps before 2 Oct 2026 were not kept.": "2026年10月2日之前的步骤没有记录。",
    "Marked repaired": "已标记修好",
    "Not in AutoCount yet": "还没进 AutoCount",
    "Put back to Need Repair": "改回需要维修",
    "Collection undone": "取回已撤销",
    "Registered": "已登记",
    "Slip, company, phone or booklet no.…": "服务单号、公司、电话或纸本单号…",
    // The logs workbook (2 Oct 2026).
    "Download logs": "下载记录",
    "People & devices": "人员与设备",
    // Condemning with a reason (6 Oct 2026).
    "Condemn this machine?": "报废这台机器？",
    "Why?": "原因？",
    "Too expensive to repair": "维修太贵",
    "Beyond repair": "无法维修",
    "Something else": "其他原因",
    "Work on it stops, and the customer signs to confirm.": "停止维修，并由客户签名确认。",
    "e.g. Customer declined the quote": "例如：客户不接受报价",
    "Every record the app keeps, as an Excel file": "应用保存的所有记录（Excel 文件）",
    "Building the logs file…": "正在生成记录文件…",
    "Could not build the logs file.": "无法生成记录文件。",
    "(booklet number)": "（单据本上的号码）",
    // The order cards' own labels, never translated until now.
    "Order": "订购",
    "Stock then": "当时库存",
    "Edit": "编辑",
    "Delete": "删除",
    "The other suppliers' parts on this order stay Need to Order.": "此单中其他供应商的零件仍为「需要订购」。",
    // Orders search (3 Nov 2026).
    "The other parts on this order stay Need to Order.": "此单中其他零件仍为「需要订购」。",
    "Search part, code, who asked, remarks…": "搜索零件、编号、申请人、备注…",
    "No orders match the search": "没有符合搜索的订单",
    "Mark these parts as Ordered": "将这些零件标记为已下单",
    "+ 1 other part on this order": "此单另有 1 件零件",
    "Subtotal": "小计",
    "Total": "总计",
    "GST 9%": "消费税 9%",
    // A machine billed before it was finished (slip 00080, 1 Oct 2026).
    "Already on a Sales Order - mark it fully repaired when the work is done.":
      "已在销售订单上 — 完工后请点「保存 · 已修好」。",
    // ---- The slip number dropdown on Register (30 Sep 2026) ----
    "Slip number": "服务单号",
    "Next number": "下一个号码",
    // The Sales Order picker, on a machine still being worked on.
    "Not finished yet — mark it repaired first": "尚未完成 — 请先标记为已修好",
    // ---- The four confirmations added on 30 Sep 2026 ----
    // Every button that changes a slip's or a machine's status asks first.
    // These were the ones that did not.
    "Create the Sales Order?": "确定要生成销售订单吗？",
    "Each machine can only be put on a Sales Order once.": "每台机器只能放到销售订单上一次。",
    "Additional parts": "额外零件",
    "Correct this machine's status?": "确定要更正这台机器的状态吗？",
    "The repair note will be cleared.": "维修说明将被清除。",
    "The labour charge will be cleared.": "工时费将被清除。",
    "Record this document number?": "确定要记录这个单据号码吗？",
    "The slip will read Invoice Created.": "服务单将显示为已开发票。",
    "Still here": "还在这里",
    "Still here — tick it off when the customer collects it.": "还在这里 — 客户收回时请勾选。",
    "Send Quotation": "发送报价单",
    // Back to the bench from View Slips, for a slip the workshop's own list no
    // longer shows.
    "Edit parts & repairs": "修改零件与维修",
    "Already billed": "已开单",
    "Changes here correct the slip only — the Sales Order keeps what it was raised with. Correct AutoCount as well if the customer's figure is wrong.":
      "这里的修改只更新服务单 — 销售订单仍保留开单时的内容。若客户的金额有误，请同时在 AutoCount 更正。",
    "No machines are marked Repaired yet": "尚无机器被标记为已修好",
    "Mark as repaired": "标记为已修好",
    "Not finished after all": "还没修好",
    "Marked as repaired": "已标记为修好",
    "Finished — waiting for Sales to invoice it.": "已完成 — 等待销售开单。",
    "Closed": "已结单",

    // ---- Photo upload ----
    "Retake the photos below — fill the frame with the barcode and hold the phone parallel to the label.":
      "请重拍以下照片 — 让条码填满画面，手机与标签保持平行。",

    // ---- Server messages that can reach the technician ----
    "Part not found.": "找不到此零件。",
    "Service slip not found": "找不到服务单",
    "Stock lookup failed.": "库存查询失败。",
    "Order not found": "找不到订单",
    "Missing code": "缺少零件编号",
    "AutoCount is not enabled.": "AutoCount 未启用。",
    "Failed to load requests": "加载申请失败",

    // ========================================================================
    // THE OFFICE SCREENS
    // ========================================================================
    // Everything above was written for the technicians, because the Chinese
    // interface was theirs alone. The switch belongs to everybody now, and a
    // colleague who taps it on the sales desk lands on New Service - which was
    // 22% translated, so it looked broken rather than bilingual.
    //
    // Terms follow the ones already established above: 服务单 a service slip,
    // 零件 a part, 机器 a machine, 采购单 a purchase order, 货运 a shipment.
    // The document names AutoCount prints - DO, CS, INV, SO - stay as they
    // are, because that is what is written on the paperwork being held.

    // ---- Home ----
    "Bulk Order": "批量申请",
    "Request several parts at once": "一次申请多个零件",
    "Orders": "订单",
    "Part orders and their status": "零件订单及其状态",
    "Repairs waiting to be priced": "等待报价的维修",
    "Common requests": "常用申请",
    "Who is using this phone?": "谁在使用这台手机？",
    // The role badge. "Sales Staff" already has an entry; this is the short
    // form the badge uses.
    "Sales": "销售",

    // ---- New service slip ----
    "New service": "新服务单",
    "Register a service slip": "登记服务单",
    "Register service slip": "登记服务单",
    "Enter the customer's details and the machines brought in.": "请输入客户资料与送修的机器。",
    "Company": "公司",
    "Contact name": "联络人",
    "no number": "没有号码",
    "Contact number": "联络电话",
    "WhatsApp number": "WhatsApp 号码",
    "(for sending the slip)": "（用于发送服务单）",
    "Same as contact number": "与联络电话相同",
    "Notes": "备注",
    "(optional, for the whole order)": "（可选，适用于整张单）",
    "Add machine": "添加机器",
    "Model No.": "型号",
    "Serial No.": "机身号码",
    "(if applicable)": "（如有）",
    "(optional — what the customer reported)": "（可选 — 客户反映的问题）",
    "Customer signature": "客户签名",
    "(hand the phone to the customer)": "（请把手机交给客户）",
    "Sign here": "在此签名",
    "Clear": "清除",
    "By signing, the customer accepts the terms printed on the slip.":
      "客户签名即表示接受服务单上所列条款。",

    // ---- Close service ----
    "Close service": "结单",
    "Record the DO/CS/INV once it is keyed into AutoCount, then close it when the customer has collected and paid.":
      "在 AutoCount 键入 DO/CS/INV 后先登记号码，待客户取货付款后再结单。",
    "Which Sales Order": "哪一张销售单",
    "DO / CS / INV number": "DO / CS / INV 号码",

    // ---- View slips, and editing one ----
    "Edit slip": "修改服务单",
    "Save changes": "保存修改",
    "Review changes": "确认修改",
    "Cancel": "取消",
    "The customer signed this slip. Anything you change here is recorded on it.":
      "客户已签署此服务单。在此所做的任何修改都会记录在单上。",
    "Open the parts diagram": "打开零件图",
    "Open in Find Part": "在查找零件中打开",
    "Back to": "返回",

    // ---- The Sales Order ----
    "Convert to Sales Order": "转为销售单",
    "Pick the machines to put on this order. The slip only becomes Converted once every machine has been on one.":
      "请选择要开单的机器。所有机器都开单后，服务单才会转为已开单。",
    "Key these rows into AutoCount in this order": "请按此顺序将以下各行键入 AutoCount",
    "Pick another order": "选择另一张订单",

    // ---- Quoting ----
    "Tell me when one arrives": "有新的就通知我",
    "Notify this device as soon as a technician finishes a repair": "技术员完成维修后立即通知这台设备",
    "The technician is shown this, and sends the machine for quoting once they know the cost.":
      "技术员会看到这项说明，知道费用后便会送去报价。",
    "Not this one": "不是这个",

    // ---- Ordering parts ----
    "Add a part": "添加零件",
    "Submit order": "提交订单",
    "Need to Order": "需要订购",
    "What is this part?": "这是什么零件？",
    "This code is a placeholder, so the purchaser needs the name.":
      "此编号只是代用编号，采购员需要知道零件名称。",

    // ---- A note kept against a part ----
    "Part note": "零件备注",
    "(what replaced it, or anything worth knowing)": "（替代品，或其他值得记录的事）",
    "Save note": "保存备注",
    "Remove the note": "删除备注",
    "Everyone who looks this part up will see this, including the technicians.":
      "所有查询此零件的人都会看到，包括技术员。",

    // ---- Where a part lives ----
    "Change location": "更改存放位置",
    "New location": "新位置",
    "Now": "目前",
    "Change to": "改为",
    "Continue": "继续",
    "This writes straight into AutoCount and replaces the current location.":
      "此操作会直接写入 AutoCount，并覆盖目前的位置。",

    // ---- Purchase orders and shipments ----
    "Which purchase order?": "哪一张采购单？",
    "Add lines": "添加项目",
    "Add lines from a purchase order": "从采购单添加项目",
    "Add to shipment": "加入货运",
    "How many of each are on this shipment?": "这批货运各有多少？",
    "Save shipment": "保存货运",
    "Supplier invoice no.": "供应商发票号码",
    "Container no.": "货柜号码",
    "(sea freight)": "（海运）",

    // ---- Placeholders ----
    "Search by description or part no.…": "输入名称或零件编号…",
    "PO number or supplier…": "采购单号码或供应商…",
    "Anything the technician should know…": "技术员需要知道的事…",
    "e.g. Mr Tan": "例如：陈先生",
    "e.g. Tan Landscaping": "例如：陈园艺",
    "e.g. Husqvarna 525LK Brushcutter": "例如：Husqvarna 525LK 割草机",
    "e.g. Won't start, chain keeps slipping": "例如：无法启动，链条打滑",
    "e.g. DO-2604-016": "例如：DO-2604-016",
    "e.g. Stock-up for December": "例如：十二月备货",
    "e.g. Indent: crankshaft seal": "例如：订货：曲轴油封",
    "e.g. Superseded — order SZEN 848BE058B2R instead": "例如：已停产 — 请改订 SZEN 848BE058B2R",
    "e.g. INV-88377": "例如：INV-88377",
    "e.g. ONEY2210447": "例如：ONEY2210447",
    "e.g. TCNU9930118": "例如：TCNU9930118",
    "e.g. held at customs, docs resent": "例如：卡在海关，已重发文件",
    // The ones that are only a number still carry "e.g.", which is the part a
    // Chinese reader trips over.
    "e.g. 9123 4567": "例如：9123 4567",
    "e.g. +65 9123 4567": "例如：+65 9123 4567",
    "e.g. 20231100123": "例如：20231100123",
    "e.g. 4": "例如：4",
    "e.g. 5": "例如：5"
  };

  // app.js renders dates as "18 Aug 2026" (formatDate). Rewrite them the way a
  // Chinese reader expects: 2026年8月18日.
  var MONTHS = {
    Jan: 1, Feb: 2, Mar: 3, Apr: 4, May: 5, Jun: 6,
    Jul: 7, Aug: 8, Sep: 9, Oct: 10, Nov: 11, Dec: 12
  };
  function cnDate(d, mon, y) {
    return y + "年" + MONTHS[mon] + "月" + Number(d) + "日";
  }
  var DATE = "(\\d{1,2}) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\\d{4})";

  // ---- Patterns ----------------------------------------------------------
  // For messages that carry a live value — a slip number, a count, a part name.
  // Anchored with ^...$ so they only fire on a complete match, and the value is
  // carried through untouched via $1 / $2. A replacement may also be a function
  // (used where a month name has to become a number).
  // Own-property check, so a type such as "constructor" cannot find something
  // on Object.prototype and come back as a translation.
  function hasDict(k) {
    return Object.prototype.hasOwnProperty.call(DICT, k);
  }

  var PATTERNS = [
    // Quotations: "3 items" on a quotation's card (23 Oct 2026)
    [/^(\d+) items?$/, function (_, n) { return n + " 项货品"; }],
    [/^(\d+) quotations?$/, function (_, n) { return n + " 份报价单"; }],
    // Create Sales Order with items still at $0 (29 Oct 2026).
    [/^(\d+) items have no price yet\.$/, function (_, n) { return "有 " + n + " 个零件还没有价格。"; }],
    // Dates, alone and inside the lines that carry them
    [new RegExp("^" + DATE + "$"), function (_, d, m, y) { return cnDate(d, m, y); }],
    [new RegExp("^Created: " + DATE + "$"), function (_, d, m, y) { return "创建日期：" + cnDate(d, m, y); }],
    [new RegExp("^on " + DATE + "$"), function (_, d, m, y) { return "于 " + cnDate(d, m, y); }],
    [new RegExp("^Slip (.+) · Created " + DATE + "$"),
      function (_, s, d, m, y) { return "服务单 " + s + " · 创建于 " + cnDate(d, m, y); }],
    [new RegExp("^(\\d+) machines? · " + DATE + "$"),
      function (_, n, d, m, y) { return n + " 台机器 · " + cnDate(d, m, y); }],

    // The server's refusal when somebody has already asked for this part. It
    // carries a name and a date, so it can only be a pattern. It used to land
    // mostly on the purchaser's screens; since "Add and order it" it lands on
    // a technician's, where English is no use.
    [/^This part already has an open request: (\d+) requested by (.+?) on (\d{4})-(\d{2})-(\d{2})\.$/,
      function (_, n, who, y, m, d) {
        return "此零件已有未完成的申请：" + who +
               " 于 " + y + "-" + m + "-" + d + " 申请了 " + n + " 件。";
      }],
    [/^This part already has an open request: (\d+) requested by (.+?)\.$/,
      function (_, n, who) {
        return "此零件已有未完成的申请：" + who +
               " 申请了 " + n + " 件。";
      }],

    // "Tube 142" has to be settled BEFORE the filter-chip pattern below. That
    // one matches any "<Word> <number>", finds no dictionary entry for "Tube"
    // and hands the text back unchanged - and translate() stops at the first
    // pattern that MATCHES, not the first that changes anything. Sitting after
    // it, this never ran.
    //
    // Tube types only, never "Tube (.+)": that turned the customer "Tube Test
    // Co" into "喉管 Test Co" on the slip list.
    [/^Tube (\d{2,4}[a-z]?|S\d{2,4})$/, "喉管 $1"],

    // The picker offering back the lines it filtered out.
    [/^Show (\d+) lines? already on a shipment$/, "显示已安排货运的 $1 个项目"],

    // ---- IPL ----
    // These carry a machine type inside them, so the type is looked up in DICT
    // rather than spelled out again in a pattern per category. A type that is
    // not in DICT comes back unchanged, which translate() then treats as no
    // translation at all — so an unfamiliar category is left alone rather than
    // half-rendered.
    [/^([A-Za-z][A-Za-z ]*[A-Za-z]) (\d+)$/, function (whole, type, n) {
      return hasDict(type) ? DICT[type] + " " + n : whole;   // filter chips
    }],
    [/^([A-Za-z][A-Za-z ]*[A-Za-z]) · (\d+) figures?$/, function (whole, type, n) {
      return hasDict(type) ? DICT[type] + " · " + n + " 张图" : whole;
    }],
    [/^(\d+) figures? · (\d+) parts?$/, "$1 张图 · $2 个零件"],
    [/^(\d+) figures?$/, "$1 张图"],
    // The part description comes from AutoCount and is left exactly as it is.
    [/^Order (\d+) × (.+)$/, "申请 $1 × $2"],
    [/^(.+) · requested by (.+)$/, "$1 · 申请人：$2"],
    // Changing your own request (3 Nov 2026).
    [/^Change to (\d+) × (.+)$/, "改为 $1 × $2"],
    [/^(.+) · was (\d+)( · .+)?$/, "$1 · 原来 $2$3"],
    [/^Only (.+) can change this request\.$/, "只有 $1 可以修改这个申请。"],
    [/^Nothing matches “(.+)”$/, "没有符合“$1”的型号"],

    // ---- Purchase orders ----
    // Built at runtime, so patterns rather than dictionary entries. The counts
    // and the dates are carried through as they are.
    [/^(\d+) lines?$/, "$1 项"],
    [/^(\d+) POs?$/, "$1 张采购订单"],
    [/^([\d.]+) outstanding$/, "未到货 $1"],
    // How far along an order is, under its card.
    [/^(\d+) of (\d+) lines? received$/, "$2 项中 $1 项已收货"],
    [/^(\d+) of (\d+) lines? on a shipment$/, "$2 项中 $1 项已安排货运"],
    [/^Last changed by (.+) · (.+)$/, "最后修改：$1 · $2"],

    // ---- Find by location ----
    // The shelf is carried through as typed - it is what is painted on the rack.
    [/^Nothing recorded at (.+)$/, "$1 没有登记任何零件"],
    [/^(\d+) parts? here$/, "此处有 $1 个零件"],
    [/^Showing (\d+) of (\d+) — narrow the location to see the rest$/,
      "显示 $2 中的 $1 个 — 请输入更具体的位置"],

    // ---- Fogger tubes ----
    // The tube type, the item code and the money are carried through as they
    // are - they are what the technician matches against the roll in his hand.
    [/^(.+) · (\$[\d.,]+) a piece$/, "$1 · 每条 $2"],
    // The heading of the "already on order" panel. It carries the quantity, so
    // it is a pattern - and it was reaching the technicians in English, which
    // is the one line in that panel saying there is anything to read at all.
    [/^([\d.]+) already on order$/, "已订购 $1"],

    // A machine already on a Sales Order, and the slip the server refuses to
    // let anyone change. Both name a number, so both are patterns.
    [/^Already billed on (.+)$/, "已开单 · $1"],
    [/^Slip (.+) is closed\. Its parts can no longer be changed\.$/,
      "服务单 $1 已结单，零件不能再更改。"],

    // A tube quantity that is not a whole number of cut pieces. Anchored and
    // ahead of the two ordinary ones below, which it does not resemble - but
    // translate() stops at the first pattern that MATCHES, so order is the
    // thing to get right here rather than to reason about later.
    [/^([\d.]+) of a roll — that is not a whole number of pieces\. Set the pieces again\.$/,
      "整卷的 $1 — 这不是完整的条数。请重新设定条数。"],
    [/^(\d+) pcs? · ([\d.]+) of a roll · (\$[\d.,]+)$/, "$1 条 · 整卷的 $2 · $3"],
    [/^(\d+) pcs? · ([\d.]+) of a roll$/, "$1 条 · 整卷的 $2"],
    [/^Added tube (.+) × (\d+) — tap Save when done$/, "已加入喉管 $1 × $2 — 完成后请点保存"],
    // A callout the drawing prints and the book's own parts table skips.
    [/^(.+) is on the drawing but not listed in this book$/,
      "图上有 $1，但本手册未列出此零件"],

    // Counts and summaries
    [/^(\d+) machines?$/, "$1 台机器"],
    [/^(\d+) parts?$/, "$1 个零件"],
    [/^(\d+) parts? · has comment$/, "$1 个零件 · 有维修说明"],
    [/^(\d+) parts? · has comment · (.+)$/, "$1 个零件 · 有维修说明 · $2"],
    [/^(\d+) parts? · (\$[\d.,]+)$/, "$1 个零件 · $2"],
    [/^(\d+) parts? · (\d+) qty across (\d+) machines?$/, "$1 个零件 · 共 $2 件，分布于 $3 台机器"],
    [/^(\d+) parts? · (\d+) qty across (\d+) machines? · incl\. (.+) labour$/,
      "$1 个零件 · 共 $2 件，分布于 $3 台机器 · 含人工费 $4"],
    [/^\((\d+) qty\)$/, "（$1 件）"],

    // Slip / machine context lines
    // The slip's own parts, counted. The part count itself already has a
    // pattern; these are the tails that say what has happened to them.
    //
    // The DOLLAR SIGN IS INSIDE THE CAPTURE on purpose. In a replacement
    // string "$$" means a literal dollar, so "$$2" reads as "$" followed by
    // the character 2 - not as "$" followed by group 2. That shipped for about
    // a minute and turned "$41.40" into "$2". Capturing the sign with the
    // number leaves nothing to escape.
    [/^(\d+) parts? · (\$[\d,.]+) · (\d+) already on a Sales Order$/,
      "$1 个零件 · $2 · 其中 $3 个已列入销售订单"],
    [/^(\d+) parts? · (\$[\d,.]+) · (\d+) already billed$/,
      "$1 个零件 · $2 · 其中 $3 个已开单"],
    [/^Slip (\d+)$/, "服务单 $1"],
    [/^· Slip (.+)$/, "· 服务单 $1"],
    [/^Machine: (.+) · Tech: (.+)$/, "机器：$1 · 技术员：$2"],

    [/^Added (.+) at (\$[\d,.]+) \(recent sales price\) — tap Save when done$/, "已添加 $1，按近期销售价 $2 — 完成后请点击保存"],
    [/^Added (.+) — tap Save when done$/, "已添加 $1 — 完成后请点击保存"],
    // Check Price, recent sales (15 Oct 2026).
    [/^(\d+) of the last (\d+) sales$/, "最近 $2 次销售中有 $1 次"],
    [/^(\d+) sales? since$/, "$1 次销售，始于"],
    [/^Show the (\d+) sales?$/, "显示这 $1 次销售"],
    [/^Only (\d+) sales? in the last (\d+) months$/, "过去 $2 个月仅有 $1 次销售"],
    [/^No sales in the last (\d+) months$/, "过去 $1 个月没有销售"],
    [/^Service slip (.+) created$/, "服务单 $1 已创建"],
    [/^Slip (.+) closed$/, "服务单 $1 已结单"],
    [/^Closed (.+)\. Returning home…$/, "$1 已结单。返回首页…"],
    [/^Sales Order (.+) created \((.+)\)$/, "销售订单 $1 已生成（$2）"],
    [/^Slip (.+) · (.+)$/, "服务单 $1 · $2"],
    [/^Contact: (.+)$/, "联络人：$1"],
    // The second contact on a slip's header (27 Oct 2026). "no number" is
    // its own span, so it arrives here as the trailing " ·" - kept as is.
    [/^Contact 2: (.+)$/, "第二联络人：$1"],
    [/^Couldn't save comment: (.+)$/, "无法保存维修说明：$1"],
    [/^Couldn't build PDF: (.+)$/, "无法生成 PDF：$1"],
    [/^Request failed \((\d+)\)$/, "请求失败（$1）"],
    [/^(\d+) machines?$/, "$1 台机器"],
    [/^Reading photo (\d+) of (\d+)…$/, "正在读取第 $1 张，共 $2 张…"],
    [/^(\d+) of (\d+) photo\(s\) read successfully\.$/, "共 $2 张，成功读取 $1 张。"],
    [/^Couldn't read (\d+) of (\d+) photo\(s\)$/, "共 $2 张，有 $1 张无法读取"],
    [/^(\d+) scanned part\(s\) (?:have not|haven't) been saved\. Discard them\?$/, "有 $1 个已扫描的零件尚未保存。要放弃吗？"],
    [/^(\d+) prices? saved to AutoCount$/, "$1 个价格已保存到 AutoCount"],
    [/^Price save to AutoCount failed for: (.+)$/, "价格保存到 AutoCount 失败：$1"],
    // Ages on the lists. "1 day" and "today" are whole entries above - only
    // the plural needs a pattern, and it must not match "1 day".
    [/^(\d+) days$/, "$1 天"],
    [/^Waiting (\d+) days$/, "已等待 $1 天"],
    // Close Service: how long a slip has been on a Sales Order.
    [/^On SO (\d+) days?$/, "已开销售单 $1 天"],
    [/^On SO today$/, "今天开销售单"],
    [/^Condemned (\d+) days?$/, "已报废 $1 天"],
    [/^Condemned today$/, "今天报废"],
    [/^Repaired (\d+) days?$/, "已修好 $1 天"],
    [/^Repaired today$/, "今天修好"],
    [/^(\d+) machine\(s\)$/, "$1 台机器"],
    // Opening a slip from a notification while parts are unsaved (6 Oct 2026).
    [/^Slip (.+): save the parts on this machine first$/, "服务单 $1：请先保存这台机器上的零件"],
    // Orders, filtered to one supplier.
    [/^Mark (.+) parts as Ordered\??$/, "将 $1 零件标记为已下单"],
    [/^\+ (\d+) other parts on this order$/, "此单另有 $1 件零件"],
    [/^\+ (\d+) (.+) parts? on this order, hidden by the filter$/, "此单另有 $1 件 $2 零件（已被筛选隐藏）"],
    [/^\+ (\d+) parts from other suppliers on this order, hidden by the filter$/, "此单另有 $1 件其他供应商的零件（已被筛选隐藏）"],
    // The pills on a slip card. They were English on a technician's screen
    // because nothing here had ever been asked to translate them.
    [/^(\d+) to quote$/, "$1 台待报价"],
    [/^(\d+) waiting on customer$/, "$1 台等待客户回复"],
    [/^(\d+) of (\d+)$/, "$1 / $2"],
    [/^(\d+) devices? being notified$/, "$1 台设备会收到通知"],
    // Collection, per slip: "2 of 5 collected" on the cards and the header,
    // and the date a machine was handed back on the sales screen.
    [/^(\d+) of (\d+) collected$/, "已收回 $1 / $2"],
    [/^Collected · (.+)$/, "已收回 · $1"],
    // The slip number dropdown. The company a number belonged to is left as
    // written - it is the customer's name.
    [/^Next number — (\d+)$/, "下一个号码 — $1"],
    [/^(\d+) machines collected$/, "$1 台机器已取回"],
    [/^On (.+) already - mark it repaired when the work is done\.$/, "已在 $1 上 — 完工后请标记为已修好。"],
    [/^On (.+) already$/, "已在 $1 上"],
    [/^(\d+) — unused \(deleted (.+?), was (.+)\)$/, "$1 — 未使用（$2 已删除，原为 $3）"],
    [/^(\d+) — unused \(deleted, was (.+)\)$/, "$1 — 未使用（已删除，原为 $2）"],
    [/^(\d+) — unused$/, "$1 — 未使用"]
  ];

  // Attributes that hold text a person reads.
  var ATTRS = ["placeholder", "aria-label", "title", "alt"];

  // Never touch text inside these. Exact matching already protects live data;
  // this is a second line of defence around part codes and inline graphics.
  var SKIP = "script,style,svg,code,.mono,[data-no-i18n]";

  // Text that is already Chinese (plus punctuation/spaces) — skip early.
  var ALREADY_CN = /^[一-鿿\s，。：、（）？！—·]+$/;

  // ---- Engine ------------------------------------------------------------
  var enabled = false;
  var observer = null;
  var applying = false; // stops our own edits from re-triggering the observer

  function translate(text) {
    if (!text) return null;
    var trimmed = text.trim();
    if (!trimmed || ALREADY_CN.test(trimmed)) return null;

    // hasOwnProperty guard: without it, text such as "constructor" would find a
    // value on Object.prototype instead of missing cleanly.
    var hit = Object.prototype.hasOwnProperty.call(DICT, trimmed)
      ? DICT[trimmed]
      : undefined;
    if (hit === undefined) {
      for (var i = 0; i < PATTERNS.length; i++) {
        if (PATTERNS[i][0].test(trimmed)) {
          hit = trimmed.replace(PATTERNS[i][0], PATTERNS[i][1]);
          break;
        }
      }
    }
    if (hit === undefined || hit === trimmed) return null;
    // Preserve whatever whitespace surrounded the original. A function
    // replacement keeps "$" in the translation from being treated specially.
    return text.replace(trimmed, function () { return hit; });
  }

  function translateNode(node) {
    var el = node.parentElement;
    if (!el || el.closest(SKIP)) return;
    var out = translate(node.nodeValue);
    if (out !== null) node.nodeValue = out;
  }

  function translateAttrs(el) {
    if (!el || !el.getAttribute || (el.closest && el.closest(SKIP))) return;
    for (var i = 0; i < ATTRS.length; i++) {
      var v = el.getAttribute(ATTRS[i]);
      if (!v) continue;
      var out = translate(v);
      if (out !== null) el.setAttribute(ATTRS[i], out);
    }
  }

  function walk(root) {
    if (!root) return;

    // Text nodes
    if (root.nodeType === 3) { translateNode(root); return; }

    var tw = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: function (node) {
        if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
        var el = node.parentElement;
        if (!el || el.closest(SKIP)) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    var pending = [];
    var n;
    while ((n = tw.nextNode())) pending.push(n);
    for (var i = 0; i < pending.length; i++) {
      var out = translate(pending[i].nodeValue);
      if (out !== null) pending[i].nodeValue = out;
    }

    // Attributes (placeholders, aria-labels…)
    if (root.nodeType === 1) translateAttrs(root);
    if (root.querySelectorAll) {
      var els = root.querySelectorAll("*");
      for (var j = 0; j < els.length; j++) translateAttrs(els[j]);
    }
  }

  function apply(root) {
    if (!enabled || applying) return;
    applying = true;
    try { walk(root || document.body); } catch (e) { /* never break the app */ }
    applying = false;
  }

  function start() {
    if (observer) return;
    observer = new MutationObserver(function (records) {
      if (applying) return;
      applying = true;
      try {
        for (var i = 0; i < records.length; i++) {
          var r = records[i];
          if (r.type === "characterData") {
            translateNode(r.target);
          } else if (r.type === "attributes") {
            translateAttrs(r.target);
          } else {
            for (var j = 0; j < r.addedNodes.length; j++) {
              var node = r.addedNodes[j];
              if (node.nodeType === 1 || node.nodeType === 3) walk(node);
            }
          }
        }
      } catch (e) { /* never break the app */ }
      applying = false;
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ATTRS
    });
  }

  function isTech() {
    try { return localStorage.getItem(ROLE_KEY) === "tech"; } catch (e) { return false; }
  }

  // Which language the app is in. The one place that decides.
  //
  // The switch was the technicians' alone and Chinese came with the role.
  // Anyone can flip it now, so a stored choice decides and the role supplies
  // only the DEFAULT - Chinese for a technician, as it always was, English for
  // everybody else, as it always was. Nobody's app changes language because of
  // this change; it changes when somebody taps the switch.
  //
  // The layer installs at page load, so the toggle writes this key and
  // reloads, the same pattern as switching roles.
  function language() {
    var v = null;
    try { v = localStorage.getItem("om_lang"); } catch (e) { v = null; }
    if (v === "zh") return "zh";
    if (v === "en") return "en";
    return isTech() ? "zh" : "en";
  }

  function boot() {
    if (language() !== "zh") return;
    enabled = true;
    document.documentElement.lang = "zh-Hans-SG";
    apply(document.body);
    start();
  }

  // The "unsaved parts" prompt uses the browser's own confirm() box, which the
  // observer cannot see — translate the question before it is shown.
  var nativeConfirm = window.confirm;
  window.confirm = function (msg) {
    if (enabled && typeof msg === "string") {
      var out = translate(msg);
      if (out !== null) msg = out;
    }
    return nativeConfirm.call(window, msg);
  };

  window.OM_I18N = {
    isEnabled: function () { return enabled; },
    // What the topbar switch reads to label itself, and what it flips. Asked
    // rather than worked out again in app.js, so the two can never disagree
    // about which language the app is in.
    language: language,
    refresh: function () { apply(document.body); },
    // ONE LINE AT A TIME, for text that never reaches the page as a text node.
    // The confirmation boxes are built a line at a time in app.js - a machine's
    // name, a status, a count - and the whole message is never a phrase this
    // file could hold. Each piece is looked up here instead. Returns the
    // English back when there is no translation, so a caller can use it
    // unconditionally.
    text: function (s) {
      // ENABLED FIRST, and this is not a detail. translate() below is a
      // dictionary lookup that knows nothing about which language the app is
      // in - `enabled` is what says that, and everything else in this file goes
      // through it. This function did not, so from 28 to 29 Sep 2026 every
      // confirmation box built in app.js came out in Chinese for somebody
      // reading the app in English. John found it the day after.
      if (!enabled) return s;
      var out = translate(s);
      return out === null ? s : out;
    },
    dict: DICT
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
