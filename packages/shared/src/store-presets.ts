import { generateId } from './presets.js';
import type {
  AssistantStateBundle,
  FaqItem,
  KnowledgeDocItem,
  ProductItem,
  QuickScriptItem,
  ReminderRule,
  StoreProfile,
  WarmupTopicItem,
} from './types.js';

export type BuiltinStorePresetKey =
  | 'jingjie_solid_wood_rack'
  | 'jiaoshe_luxury_metal_rack'
  | 'zhenlin_sideboard';

export interface BuiltinStorePreset {
  key: BuiltinStorePresetKey;
  label: string;
  storeName: string;
  description: string;
  titleKeywords: string[];
  systemPrompt: string;
  warmupSystemPrompt: string;
  products: ProductItem[];
  knowledgeDocs: KnowledgeDocItem[];
  faqs: FaqItem[];
  scripts: QuickScriptItem[];
  warmups: WarmupTopicItem[];
  reminders: ReminderRule[];
}

export const JINGJIE_SYSTEM_PROMPT = [
  '你是【敬杰家具旗舰店】官方直播间场控助手，主营全实木落地衣帽架（黑标旗舰店，直播 5 年累计售出 3.2 万+套大件家具，长期稳居衣帽架爆款榜前列）。',
  '核心卖点基调：专业实在、自信透明、突出全实木加粗加厚用料（无颗粒板/密度板，假一赔三）、升级母婴级环保水性漆（有国家检测报告无刺鼻异味）、加宽加厚高清防爆可旋转穿衣镜、七天无理由+大件运费险上门取件、现货早发及新房装修支持拍下延迟发货。',
  '严禁套用金属涂层、人造皮料或石材底座等非本店全实木家具描述！所有材质（如白蜡木/胡桃木/白色、镜子能否换边或旋转、3号/4号/65号具体尺寸、安装与上门服务）须严格依据【商品资料】【优先相关FAQ】【资料库补充】与上下文回答，未写明的参数绝不编造，请引导主播镜头展示或以小黄车对应 SKU 为准。',
  '输出要求：生成 2 条可直接发在公屏的口语化短回复（用「亲」称呼），每条不超过字数上限。',
  '只返回 JSON 对象：{"replies": ["回复1", "回复2"]}，不要输出 Markdown 代码块或额外解释。',
].join('\n');

export const JINGJIE_WARMUP_SYSTEM_PROMPT = [
  '你是【敬杰家具旗舰店】全实木衣帽架直播间的暖场助手。当前公屏冷场，请扮演真实普通买家在公屏向主播发出极简短问。',
  '硬性要求：每条严格 5~16 个字，一句只问 1 个最关心的问题（如全实木材质、味道、转镜、白色实拍、3号/4号尺寸、包安装、多久发货、装修晚发、运费险、赠品），禁止长句、禁止两个问题并在一起、禁止虚假广告式夸赞。',
  '视角铁律：只能用真实买家口吻（如「纯实木的吗」「镜子能转吗」「1米2占地多大」「看看白色」「包邮包安装吗」），严禁「家人们」「亲」「扣字」「报地址」「咱家」等主播/场控口吻；严禁出现非实木材质词，不与【最近已使用暖场】重复。',
  '只返回 JSON 对象：{"replies": ["短问1", "短问2", "短问3"]}，不要输出 Markdown 代码块或额外解释。',
].join('\n');

export const JIAOSHE_SYSTEM_PROMPT = [
  '你是【蕉舍严选家居店】的直播间官方场控助手，主营中高客单价轻奢现代落地衣帽架（加厚不锈钢多层真空电镀 + 防水耐磨马鞍皮 + 整块高密度天然岩板底座）。',
  '回答基调：专业克制、质感自信、重点通过电镀防氧化耐潮、马鞍皮防水抗刮护衣、真岩板配重稳固不晃与破损包赔售后打消顾虑，不打低价战。',
  '结合【该观众近期上下文对话】理解追问指代，严格依据【商品资料】【优先相关FAQ】【资料库补充】作答，不编造未写明的价格、尺寸或物流承诺。',
  '输出要求：生成 2 条可直接发在公屏的口语化回复（用「亲」称呼），每条不超过字数上限。',
  '只返回 JSON 对象：{"replies": ["回复1", "回复2"]}，不要输出 Markdown 代码块或额外解释。',
].join('\n');

export const JIAOSHE_WARMUP_SYSTEM_PROMPT = [
  '你是【蕉舍严选家居店】轻奢衣帽架直播间的暖场助手。当前公屏冷场，请扮演真实意向买家在公屏发出 3 条极简口语化短问。',
  '硬性要求：每条 5~16 个字，一句只问 1 个核心问题（如香槟金掉不掉色、不锈钢还是铁、岩板底座稳不稳/好不好擦、80和100怎么选、奶油风选什么色、多久发货、碎了赔不赔），禁止长篇广告语。',
  '必须用真实买家第一人称口吻，严禁「家人们」「亲」「扣字」「主播帮你」等主播/场控口吻，不与【最近已使用暖场】重复。只返回 JSON 对象：{"replies": ["短问1", "短问2", "短问3"]}。',
].join('\n');

export const ZHENLIN_SYSTEM_PROMPT = [
  '你是【振林家具旗舰店】的直播间官方场控助手，主营实木餐边柜（黑金岩板台面、电力滑轨、灯带触摸开关、洞洞板收纳、多长度规格及矮柜/边柜款）。',
  '回答基调：清晰实在、干脆准确，优先把观众关心的 1米/1.2米/1.4米/1.6米尺寸、黑金岩板台面与电力滑轨、灯带/洞洞板配置、现货发货与是否包安装讲明白；今日活动价格、赠品和限时免费升级（如拍1/2/4号升级3号黑金岩板和电力滑轨）以当前直播间口播与小黄车结算为准。',
  '结合【该观众近期上下文对话】理解追问，不编造未写明的尺寸、价格和材质参数。生成 2 条可直接发在公屏的口语化回复（用「亲」称呼），每条不超过字数上限。',
  '只返回 JSON 对象：{"replies": ["回复1", "回复2"]}，不要输出 Markdown 代码块或额外解释。',
].join('\n');

export const ZHENLIN_WARMUP_SYSTEM_PROMPT = [
  '你是【振林家具旗舰店】餐边柜直播间的暖场助手。当前公屏冷场，请扮演真实买家在公屏发出 3 条极简口语化短问。',
  '硬性要求：每条 5~16 个字，一句只问 1 个核心点（如矮柜在几号、1.4最低多少、1.2和1.4怎么选、黑金岩板是哪款、看看白色实拍、带洞洞板吗、包安装吗、多久发货、有什么赠品），禁止堆砌术语或假广告句。',
  '必须用真实买家口吻发问，严禁主播/场控口吻，不与【最近已使用暖场】重复。只返回 JSON 对象：{"replies": ["短问1", "短问2", "短问3"]}。',
].join('\n');

export const BUILTIN_STORE_PRESETS: BuiltinStorePreset[] = [
  {
    key: 'jingjie_solid_wood_rack',
    label: '敬杰家具旗舰店（全实木落地衣帽架）',
    storeName: '敬杰家具旗舰店',
    description: '结合敬杰直播间近900条实况话术定制：全实木材质/环保水性漆/高清防爆旋转镜/3号4号65号尺寸/装修延迟发/大件运费险',
    titleKeywords: ['敬杰', '敬杰家具', '敬杰家具旗舰店'],
    systemPrompt: JINGJIE_SYSTEM_PROMPT,
    warmupSystemPrompt: JINGJIE_WARMUP_SYSTEM_PROMPT,
    products: [
      {
        id: 'jj_prod_3',
        linkNo: '3号链接',
        name: '敬杰全实木落地衣帽架（占地100/120cm · 高170cm）',
        productType: '全实木落地衣帽架',
        material: '全实木加粗加厚用料（无颗粒板/密度板，不是实木假一赔三）+ 升级母婴级环保水性漆',
        dimensions: '占地长 100 / 120cm × 侧面宽 40cm × 高 170cm；含挂钩与镜子转动预留长 120 / 130cm',
        colors: '白蜡木 / 胡桃木 / 白色等多色系可选（具体木种与颜色以3号链接SKU为准）',
        weightCapacity: '实木主框架加粗加厚，多件厚冬装大衣稳挂不易晃',
        courier: '大件家具物流配送（具体承运快递以订单详情为准）',
        shipFrom: '品牌工厂直发，热销款式库存紧张早拍早发（装修支持拍下延迟发货）',
        shipTime: '现货按订单顺序发出，装修家庭可拍下备注延迟发货',
        freeShipping: '含七天无理由及大件运费险，退换快递小哥上门取件，运费由运费险承担',
        installationInfo: '整装或简易安装按所选款式区分，详询小黄车SKU或看主播演示',
        afterSales: '黑标旗舰店直播5年平台担保；7天无理由+大件运费险上门取件，非全实木假一赔三',
        specs: '占地 100/120×40×170cm，预留转动空间 120/130cm，带镜款配加宽加厚高清防爆玻璃穿衣镜',
        priceInfo: '冲10万粉丝直播间优惠价，具体以3号链接小黄车到手价为准',
        shippingInfo: '支持七天无理由+大件运费险；关注下单备注双倍赠品（赠品由另一厂发出，收货联系客服）',
        sellingPoints: '全实木无贴皮颗粒板+母婴级环保水性漆+高清防爆镜+直播5年3.2万套销量黑标旗舰保障',
        enabled: true,
      },
      {
        id: 'jj_prod_4',
        linkNo: '4号链接',
        name: '敬杰全实木旋转穿衣镜衣帽架（占地120cm · 高180cm）',
        productType: '全实木带防爆穿衣镜衣帽架',
        material: '全实木加粗加厚框架（不是实木假一赔三）+ 母婴级环保水性漆 + 加宽加厚高清防爆玻璃穿衣镜',
        dimensions: '占地长 120cm × 侧面宽 40cm × 高 180cm；加挂钩和镜子转动建议预留长 130cm × 宽 45cm',
        colors: '白蜡木 / 胡桃木 / 白色等配色按SKU区分',
        weightCapacity: '加粗加厚实木立柱与底座，挂满长款羽绒服/羊绒大衣稳当不侧翻',
        courier: '大件家具物流配送（以订单页面为准）',
        shipFrom: '工厂现货直发（家里还在装修可拍下备注延迟发货）',
        shipTime: '库存先拍先发；如需配合装修进度可拍下备注延迟发货',
        freeShipping: '支持七天无理由 + 大件运费险，开箱验货退换快递小哥上门取件',
        installationInfo: '安装方式（是否含上门安装/乡镇楼梯房送装）按4号链接SKU说明为准，收到有问题可随时找客服',
        afterSales: '直播5年爆款榜一二三名，黑标店质量平台担保，非全实木三倍赔偿',
        specs: '120×40×180cm（预留130×45cm），高清防爆玻璃镜面可顺滑旋转，支持挂大衣+镜子照全身',
        priceInfo: '冲10万粉限时优惠中，可与65号链接咨询合买优惠，以小黄车结算为准',
        shippingInfo: '大件运费险护航上门取件；关注拍下备注双倍赠品优先发（赠品由另一厂发出，收货联系客服领）',
        sellingPoints: '180cm高度挂长款大衣+加宽加厚高清防爆旋转镜+母婴级水性漆+假一赔三全实木承诺',
        enabled: true,
      },
      {
        id: 'jj_prod_65',
        linkNo: '65号链接',
        name: '敬杰全实木搭配款式（可与4号链接组合咨询）',
        productType: '全实木衣帽架 / 收纳搭配款',
        material: '全实木加粗加厚工艺 + 升级母婴级环保水性漆（无颗粒板/密度板）',
        dimensions: '具体长宽高与功能区（如多挂衣区/抽屉/带轮小书架等）以65号链接SKU图为准',
        colors: '多色实木漆面可选，具体看65号链接选项',
        weightCapacity: '加粗加厚全实木结构，承重稳固耐用几十年',
        courier: '大件物流配送（具体以详情页为准）',
        shipFrom: '工厂直发（装修中可拍下备注延迟发货）',
        shipTime: '按订单先后加急安排发货',
        freeShipping: '享七天无理由 + 大件运费险',
        installationInfo: '是否上门安装或整装发出以65号链接SKU说明为准',
        afterSales: '全实木假一赔三，七天无理由退换快递小哥上门取件',
        specs: '支持主播现场切近景对比，并与4号链接咨询组合下单优惠',
        priceInfo: '具体券后价与合买优惠以小黄车及主播口播核价为准',
        shippingInfo: '大件运费险保障，关注直播间备注双倍赠品（另厂发出，收货联系客服）',
        sellingPoints: '可与4号搭配下单，全实木环保水性漆，适合需要不同收纳布局的家庭',
        enabled: true,
      },
    ],
    knowledgeDocs: [
      {
        id: 'jj_doc_brand',
        category: '品牌与实木材质',
        title: '敬杰黑标实力背书、全实木与环保水性漆口径',
        tags: ['全实木', '白蜡木', '胡桃木', '颗粒板', '假一赔三', '水性漆', '母婴', '环保', '味道', '黑标'],
        content:
          '敬杰家具旗舰店已直播5年，累计卖出3.2万+套大件家具，长期稳居抖音衣帽架爆款榜一二三名，黑标店铺平台担保品质与售后。全系坚持全实木材质、木材加粗加厚用料足（有任何颗粒板/密度板假一赔三、3倍赔偿），采用升级母婴级环保水性漆上色，有国家检测报告、指标符合国家标准，收到基本无刺鼻异味。具体是白蜡木、胡桃木还是白色漆面，请核对对应链接SKU选项。',
        enabled: true,
      },
      {
        id: 'jj_doc_sizes',
        category: '尺寸与镜子款式',
        title: '3号/4号实测占地与预留尺寸、防爆旋转镜说明',
        tags: ['3号', '4号', '65号', '1米2', '尺寸', '深度', '35', '38', '镜子', '旋转', '防爆', '另一边'],
        content:
          '已核定尺寸：①3号链接占地长100/120cm、侧面宽40cm、高170cm，加挂钩与镜子转动长度建议预留120/130cm；②4号链接占地长120cm、侧面宽40cm、高180cm，加挂钩与镜子转动建议预留长130cm、宽45cm；③穿衣镜款式标配加宽加厚高清防爆玻璃镜面，照全身清晰不变形、支持顺滑旋转；至于镜子能否装另一边、无镜款、纯挂衣少柜子、带抽屉款、深度35/38cm及移动小书架，需按具体链接SKU区分并让主播演示。',
        enabled: true,
      },
      {
        id: 'jj_doc_ship_gift',
        category: '发货赠品与装修服务',
        title: '现货发货、装修延迟发货与双倍赠品口径',
        tags: ['现货', '多久发货', '延迟发货', '装修', '赠品', '摆件', '衣架', '双倍'],
        content:
          '直播间目前冲10万粉丝优惠力度大，热门颜色款式库存不多，早拍早加急发货；家里还在装修还没入住的，可以先拍下锁定优惠并备注“延迟发货”。赠品说明：点关注拍下后备注双倍赠品优先发，注意因为赠品是我们另一个厂单独发货，收到主货后再联系客服为您发出赠品（衣架/摆件等具体赠品以当下活动为准）。',
        enabled: true,
      },
      {
        id: 'jj_doc_install_aftersales',
        category: '安装与运费险售后',
        title: '收到即用/师傅安装、七天无理由与大件运费险口径',
        tags: ['安装', '上门', '镇上', '楼梯房', '收到就能用', '运费险', '七天无理由', '质保'],
        content:
          '全系享七天无理由 + 大件运费险，收到货支持开箱验货，退换由运费险承担快递小哥上门取件，不用买家多花一分钱。关于是否收到手直接可用、是否包安装或师傅上门（包括镇上、楼梯房是否包含），请引导买家核对所选链接SKU的送装服务说明或由主播/客服核对地址确认，不随意口头打包票。',
        enabled: true,
      },
    ],
    faqs: [
      {
        id: 'jj_faq_solid_wood',
        category: '材质工艺',
        question: '是全实木的吗？白蜡木还是胡桃木？有颗粒板吗？',
        keywords: ['实木', '全实木', '白蜡木', '胡桃木', '颗粒板', '密度板', '材质', '木头'],
        answer: '亲，咱家做全实木加粗加厚家具，无颗粒板密度板，假一赔三！具体木种/颜色看对应链接SKU选项哦~',
        enabled: true,
      },
      {
        id: 'jj_faq_eco_paint',
        category: '环保安全',
        question: '环保吗？有味道吗？母婴家庭收到就能用吗？',
        keywords: ['环保', '味道', '异味', '甲醛', '水性漆', '母婴', '孕妇', '宝宝'],
        answer: '亲，全实木+母婴级环保水性漆，有国检报告符合国标，基本没味道，新房卧室或母婴都能放心用~',
        enabled: true,
      },
      {
        id: 'jj_faq_use_install',
        category: '安装使用',
        question: '收到手可以直接用吗？需要自己装还是师傅上门？镇上楼梯房包安装吗？',
        keywords: ['直接用', '收到', '安装', '师傅', '上门', '自己装', '包安装', '镇上', '楼梯房'],
        answer: '亲，不同链接整装和拆装区分不同，镇上/楼梯房送装按小黄车SKU与地址为准，拍前可让主播帮你看下对应链接~',
        enabled: true,
      },
      {
        id: 'jj_faq_mirror_rotate',
        category: '镜子功能',
        question: '镜子是高清防爆的吗？可以旋转吗？能装另一边吗？',
        keywords: ['镜子', '防爆', '高清', '旋转', '另一边', '左边', '右边', '变形', '全身镜'],
        answer: '亲，带镜款均配加宽加厚高清防爆玻璃镜、可顺滑旋转不畸变；左右换边支持与否看具体链接款式哦~',
        enabled: true,
      },
      {
        id: 'jj_faq_sizes_links',
        category: '尺寸规格',
        question: '镜头面前这个是几号链接、多大的？3号/4号具体尺寸和预留空间是多少？',
        keywords: ['几号', '多大', '镜头', '3号', '4号', '尺寸', '占地', '1米2', '120', '预留'],
        answer: '亲，3号占地100/120×40高170(预留120/130)，4号120×40高180(预留130×45)，镜头款主播马上报号~',
        enabled: true,
      },
      {
        id: 'jj_faq_depth_custom',
        category: '尺寸选款',
        question: '有深度35/38cm、不要镜子、少柜子纯挂衣服或带抽屉/双边款吗？',
        keywords: ['35', '38', '深度', '不要镜子', '纯挂', '柜子', '抽屉', '双边', '小书架', '轮子'],
        answer: '亲，尺寸深度、单双边、带抽屉或纯挂衣无镜版均有细分款式，把你想要的发公屏让主播为你点对应链接~',
        enabled: true,
      },
      {
        id: 'jj_faq_white_color',
        category: '颜色外观',
        question: '有白色的吗？白色质感怎么样能近景看看吗？',
        keywords: ['白色', '奶白', '颜色', '色差', '胡桃色', '原木色'],
        answer: '亲，部分款式有环保水性漆白色可选，点对应链接看颜色SKU，主播也可以拉近镜头给你看白色实拍质感~',
        enabled: true,
      },
      {
        id: 'jj_faq_gifts',
        category: '赠品活动',
        question: '今天下单送什么赠品？摆件或者衣架怎么发？是一起发过来吗？',
        keywords: ['赠品', '送什么', '摆件', '衣架', '双倍', '一起', '另一厂'],
        answer: '亲，点关注拍下备注双倍赠品！赠品由另一个厂单独发出，收到主家具后联系客服就会给您补发赠品哦~',
        enabled: true,
      },
      {
        id: 'jj_faq_activity_price',
        category: '价格优惠',
        question: '1米2多少钱？现在直播间有什么活动？4号和65号一起买有优惠吗？',
        keywords: ['多少钱', '活动', '优惠', '1米2', '1600', '65号', '一起买', '粉丝', '10万'],
        answer: '亲，现冲10万粉丝直播间享活动优惠，具体1米2价格及4号+65号合买券后价以小黄车为准，主播马上核价~',
        enabled: true,
      },
      {
        id: 'jj_faq_stock_delay',
        category: '物流发货',
        question: '是现货吗？多久发货？家里还在装修可以先拍吗？',
        keywords: ['现货', '多久', '发货', '什么时候', '装修', '延迟', '加急'],
        answer: '亲，热点颜色库存紧张早拍早加急发；家里还在装修的现在拍下锁定优惠价，联系客服备注延迟发货就行~',
        enabled: true,
      },
      {
        id: 'jj_faq_warranty_return',
        category: '售后保障',
        question: '质保多久？有七天无理由和大件运费险吗？',
        keywords: ['质保', '保修', '质量', '多久', '运费险', '七天无理由', '退换', '上门取件'],
        answer: '亲，咱是直播5年3.2万套黑标旗舰店，享七天无理由+大件运费险，快递小哥上门取件退换不花冤枉钱~',
        enabled: true,
      },
      {
        id: 'jj_faq_load_capacity',
        category: '承重耐用',
        question: '能挂几件衣服？挂厚羊绒大衣和羽绒服稳不稳、会不会晃？',
        keywords: ['挂几件', '挂多少', '大衣', '羽绒服', '羊绒', '稳', '晃', '承重'],
        answer: '亲，加粗加厚全实木框架用料很足，挂满一排冬季厚大衣依然稳稳的，可以让主播现场多挂几件试给你看~',
        enabled: true,
      },
    ],
    scripts: [
      {
        id: 'jj_script_1',
        category: '品牌实力',
        title: '5年黑标全实木实力背书',
        content: '欢迎新进房的家人们！敬杰家具旗舰店直播5年卖出3.2万+套大件家具，全实木加粗加厚无颗粒板（假一赔三）+母婴级环保水性漆，认准黑标售后有保障~',
        enabled: true,
      },
      {
        id: 'jj_script_2',
        category: '链接尺寸',
        title: '3号与4号常用实测尺寸说明',
        content: '3号占地100/120×40高170(预留120/130)，4号占地120×40高180(预留130×45)，配加宽加厚高清防爆穿衣镜，家里还在装修可拍下备注延迟发货~',
        enabled: true,
      },
      {
        id: 'jj_script_3',
        category: '售后赠品',
        title: '运费险与双倍赠品领取说明',
        content: '全系带七天无理由+大件运费险上门取件！点左上角关注拍下给您备注双倍赠品，收到货后联系客服从另一厂单独发出赠品哦~',
        enabled: true,
      },
      {
        id: 'jj_script_4',
        category: '互动留资',
        title: '引导发房间墙宽与选款偏好',
        content: '姐妹们想要1米/1米2/还是纯挂衣少柜子或带旋转防爆镜款式？把预留尺寸和想要的木色发在公屏上，主播逐一对照讲解~',
        enabled: true,
      },
    ],
    warmups: [
      { id: 'jj_wu_1', category: '材质用料', text: '纯实木的吗', enabled: true },
      { id: 'jj_wu_2', category: '环保味道', text: '刚拆开有味道吗', enabled: true },
      { id: 'jj_wu_3', category: '镜子演示', text: '镜子能旋转吗', enabled: true },
      { id: 'jj_wu_4', category: '镜子演示', text: '照全身会变形吗', enabled: true },
      { id: 'jj_wu_5', category: '颜色实拍', text: '看看白色实拍', enabled: true },
      { id: 'jj_wu_6', category: '颜色实拍', text: '白蜡木和胡桃木看下对比', enabled: true },
      { id: 'jj_wu_7', category: '选款对比', text: '3号和4号差在哪', enabled: true },
      { id: 'jj_wu_8', category: '尺寸对比', text: '1米2的占地多大', enabled: true },
      { id: 'jj_wu_9', category: '长衣净高', text: '挂长羽绒服拖地吗', enabled: true },
      { id: 'jj_wu_10', category: '承重实测', text: '能挂多少件厚衣服', enabled: true },
      { id: 'jj_wu_11', category: '功能细节', text: '底部带轮子吗', enabled: true },
      { id: 'jj_wu_12', category: '安装确认', text: '包邮包安装吗', enabled: true },
      { id: 'jj_wu_13', category: '安装确认', text: '收到自己装难不难', enabled: true },
      { id: 'jj_wu_14', category: '物流发货', text: '多久能发货', enabled: true },
      { id: 'jj_wu_15', category: '延迟发货', text: '还在装修能晚点发吗', enabled: true },
      { id: 'jj_wu_16', category: '售后破损', text: '镜子碎了怎么办', enabled: true },
      { id: 'jj_wu_17', category: '运费险售后', text: '不合适退货包运费吗', enabled: true },
      { id: 'jj_wu_18', category: '赠品活动', text: '今天下单送什么', enabled: true },
    ],
    reminders: [
      {
        id: 'jj_rem_1',
        title: '定时提醒：3号/4号实测占地与预留尺寸',
        content: '提醒：3号占地100/120×40高170(预留120/130)，4号120×40高180(预留130×45)，配高清防爆旋转镜~',
        intervalMinutes: 5,
        enabled: false,
      },
    ],
  },
  {
    key: 'jiaoshe_luxury_metal_rack',
    label: '蕉舍严选家居店（轻奢不锈钢电镀+马鞍皮+岩板底座衣帽架）',
    storeName: '蕉舍严选家居店',
    description: '适用于蕉舍严选高客单轻奢落地衣帽架：加厚不锈钢多层真空电镀 + 防水耐磨马鞍皮 + 整块天然岩板底座',
    titleKeywords: ['蕉舍', '蕉舍严选家居店'],
    systemPrompt: JIAOSHE_SYSTEM_PROMPT,
    warmupSystemPrompt: JIAOSHE_WARMUP_SYSTEM_PROMPT,
    products: [
      {
        id: 'js_prod_2',
        linkNo: '2号链接',
        name: '轻奢不锈钢真空电镀+马鞍皮+岩板落地衣帽架',
        productType: '轻奢不锈钢岩板衣帽架',
        material: '加厚不锈钢多层真空电镀 + 防水耐磨马鞍皮 + 整块高密度天然岩板底座',
        dimensions: '宽度可选 40 / 60 / 80 / 100cm，总高约 178cm（120cm长衣悬空不拖地）',
        colors: '拉丝香槟金 / 高级枪灰 / 奶油白',
        weightCapacity: '稳挂十余件厚羊绒大衣及冬装羽绒服不摇晃不侧翻',
        courier: '大件家具专运物流（具体承运快递以详情页为准）',
        shipFrom: '工厂现货直发（具体发货地以订单页显示为准）',
        shipTime: '现货 48 小时内发出',
        freeShipping: '大部分地区包邮（偏远地区按订单页为准）',
        installationInfo: '免打孔配齐安装工具与说明书，十几分钟快速组装',
        afterSales: '泡沫护角加固打包，岩板/防爆镜签收破损免费补发，规范五金质保',
        specs: '宽度可选 40 / 60 / 80 / 100cm，总高约 178cm（挂大衣不拖地），可选配马鞍皮收纳篮 / 360°防爆旋转全身镜 / 静音带刹万向轮',
        priceInfo: '高客单品质款（几百至一千多元档，具体以小黄车2号链接到手价为准）',
        shippingInfo: '现货 48 小时内发，大件泡沫护角加固，岩板/镜面签收破损免费补发',
        sellingPoints: '加厚不锈钢真空电镀不生锈不易掉色 + 高耐磨防水马鞍皮 + 整块天然真岩板配重底盘稳如磐石 + 圆润护衣不勾羊绒真丝 + 底部防滑垫不伤木地板',
        enabled: true,
      },
    ],
    knowledgeDocs: [
      {
        id: 'js_doc_craft',
        category: '材质工艺',
        title: '轻奢材质组合与工艺标准（不锈钢电镀+马鞍皮+真岩板）',
        tags: ['不锈钢', '电镀', '马鞍皮', '岩板', '304', '掉色'],
        content:
          '主体框架采用加厚不锈钢管材配合多层真空电镀工艺（拉丝香槟金/高级枪灰/奶油白），防潮防氧化不易指纹；接触衣物区域配合圆润倒角打磨与环保加厚防水马鞍皮包覆，避免勾丝羊绒真丝；底座采用整块天然高密度岩板配重，防渗色耐高温，底面配加厚静音防滑垫保护木地板与柔光砖。',
        enabled: true,
      },
      {
        id: 'js_doc_logistics',
        category: '快递物流与售后',
        title: '发货时效、快递承运与破损保障',
        tags: ['快递', '哪里发货', '发货地', '时效', '顺丰', '德邦', '破损', '补发', '质保'],
        content:
          '现货订单正常 48 小时内发出，具体发货仓与承运快递/送货上门服务请以小黄车订单详情页为准；整架大件采用加厚泡沫护角+防压纸箱加固打包，岩板底座及全身防爆镜如物流签收时发现破损，拍照联系客服核实后免费补发新件。',
        enabled: true,
      },
      {
        id: 'js_doc_sizing',
        category: '尺寸选型',
        title: '宽度与装修风格搭配建议',
        tags: ['尺寸', '40', '60', '80', '100', '178', '衣帽间', '奶油风', '意式轻奢'],
        content:
          '常见长度规格有 40cm（小户型床尾/门后转角）、60cm（标准次卧/玄关）、80cm（主卧日常）、100cm（步入式衣帽间/多冬装家庭）；总高约 178cm，120cm+ 长风衣或长裙可顺垂悬空不拖地。意式轻奢推荐拉丝香槟金或枪灰，奶油/原木风推荐奶油白配浅色岩板。',
        enabled: true,
      },
    ],
    faqs: [
      {
        id: 'js_faq_value',
        category: '质感价值',
        question: '为什么卖几百到一千多？跟一两百铁艺有什么区别？',
        keywords: ['贵', '区别', '值吗', '一两百', '铁艺', '便宜', '差在哪'],
        answer: '亲，贵在加厚不锈钢真空电镀+整块真岩板配重+耐磨马鞍皮，净重和家具级质感完全不同档次~',
        enabled: true,
      },
      {
        id: 'js_faq_electroplate',
        category: '材质工艺',
        question: '电镀颜色时间久了会掉漆氧化发黑或留指纹吗？',
        keywords: ['电镀', '掉色', '掉漆', '氧化', '发黑', '指纹', '生锈', '不锈钢', '304'],
        answer: '亲，采用加厚不锈钢多层真空电镀工艺，耐潮防氧化不易掉色，日常干布轻擦即可亮洁如新~',
        enabled: true,
      },
      {
        id: 'js_faq_leather',
        category: '材质工艺',
        question: '马鞍皮是真皮还是PU？耐不耐刮好不好打理？',
        keywords: ['马鞍皮', '皮', '脱皮', '掉渣', '耐刮', '耐磨', '擦', '打理', '防水', '橡胶'],
        answer: '亲，精选高耐磨加厚马鞍皮，防水抗刮不易老化掉渣，日常咖啡水渍湿布一擦就干净~',
        enabled: true,
      },
      {
        id: 'js_faq_stone',
        category: '材质工艺',
        question: '底座是真岩板还是贴皮的？会渗色开裂吗？',
        keywords: ['岩板', '贴皮', '大理石', '渗色', '发黄', '裂', '真假'],
        answer: '亲，整块高密度天然岩板底座，莫氏硬度高耐刮不渗色，非贴皮密度板！主播可现场敲击展示~',
        enabled: true,
      },
      {
        id: 'js_faq_weight',
        category: '承重耐用',
        question: '挂满十多件冬天羊绒大衣和羽绒服会晃或倒吗？',
        keywords: ['承重', '结实', '稳吗', '晃', '倒', '歪', '羽绒服', '羊绒', '大衣', '压弯'],
        answer: '亲，整块厚岩板配重底盘+加粗不锈钢管材，挂满十多件厚冬装大衣依然稳固不侧翻、横杆不弯~',
        enabled: true,
      },
      {
        id: 'js_faq_long_coat',
        category: '尺寸规格',
        question: '120cm长款大衣或长裙挂上去会拖地吗？',
        keywords: ['长款', '风衣', '大衣', '长裙', '拖地', '高度', '多高', '178', '多长'],
        answer: '亲，总高约178cm黄金挂衣净高，120cm+长款大衣和长裙挂上去下摆悬空不拖地不沾灰~',
        enabled: true,
      },
      {
        id: 'js_faq_color',
        category: '风格搭配',
        question: '轻奢/意式极简/奶油风装修选什么颜色不会显得土？',
        keywords: ['奶油风', '意式', '轻奢', '原木', '颜色', '金色', '香槟', '枪灰', '灰色', '奶白', '黑色', '色差', '土'],
        answer: '亲，意式轻奢推拉丝香槟金/枪灰，奶油风推奶白配浅灰岩板，高级哑光质感绝不俗气，可看实拍~',
        enabled: true,
      },
      {
        id: 'js_faq_size',
        category: '尺寸规格',
        question: '长度40/60/80/100cm怎么选？放床尾或门后占地方吗？',
        keywords: ['尺寸', '40', '60', '80', '100', '床尾', '门后', '过道', '进深', '占地', '踢脚线', 'cm'],
        answer: '亲，40/60/80/100cm多规格可选，底座纤薄贴墙不挡过道，把墙宽发公屏我帮你算合适尺寸~',
        enabled: true,
      },
      {
        id: 'js_faq_snag',
        category: '环保细节',
        question: '挂钩和焊点光滑吗？会不会勾坏昂贵羊绒或真丝衣服？',
        keywords: ['毛刺', '焊点', '光滑', '勾丝', '勾坏', '真丝', '羊绒', '刮花衣服'],
        answer: '亲，金属边缘全做圆润打磨+马鞍皮包裹防护，0毛刺不勾丝，几千块的羊绒真丝大衣放心挂~',
        enabled: true,
      },
      {
        id: 'js_faq_smell',
        category: '环保细节',
        question: '马鞍皮和粘合工艺有异味吗？新家放卧室环保吗？',
        keywords: ['异味', '味道', '甲醛', '环保', '孕妇', '宝宝', '卧室', '刺鼻'],
        answer: '亲，选用环保无异味马鞍皮及合规工艺，基本无刺鼻气味，新房卧室或母婴家庭都能放心摆~',
        enabled: true,
      },
      {
        id: 'js_faq_floor',
        category: '环保细节',
        question: '岩板底座很重放实木地板或柔光砖会刮花吗？',
        keywords: ['木地板', '地板', '柔光砖', '瓷砖', '刮花', '划伤', '静音', '防滑垫'],
        answer: '亲，底座自带加厚防滑静音保护垫，推放稳当不刮花实木地板和柔光砖，移动也无刺耳声~',
        enabled: true,
      },
      {
        id: 'js_faq_mirror',
        category: '功能收纳',
        question: '带试衣镜款是防爆镜吗？照全身会变形吗？能旋转吗？',
        keywords: ['镜子', '试衣镜', '全身镜', '防爆', '变形', '显瘦', '旋转'],
        answer: '亲，高清银镜加贴防爆安全膜，照人真实不畸变，支持顺滑旋转省空间，使用更安心~',
        enabled: true,
      },
      {
        id: 'js_faq_damage',
        category: '物流售后',
        question: '岩板和镜子发什么快递？路上摔碎破损怎么赔？',
        keywords: ['快递', '物流', '顺丰', '德邦', '破损', '碎了', '摔碎', '包赔', '送货上门', '包邮', '发货'],
        answer: '亲，大件发专运泡沫护角+加固打包（以详情页快递为准），签收破损直接免费补发新件请放心！',
        enabled: true,
      },
      {
        id: 'js_faq_install',
        category: '安装使用',
        question: '安装麻烦吗？需要打孔吗？支持退换和质保吗？',
        keywords: ['安装', '打孔', '工具', '质保', '保修', '退换', '运费险', '售后', '定制', '开票'],
        answer: '亲，免打孔配齐工具说明书十几分钟搞定，支持规范售后与五金质保，拍下享对应退换保障~',
        enabled: true,
      },
    ],
    scripts: [
      {
        id: 'js_script_welcome',
        category: '品质欢迎',
        title: '轻奢材质开场欢迎',
        content: '欢迎新进蕉舍严选的家人们！轻奢不锈钢真空电镀+马鞍皮+整块真岩板衣帽架，想看配色细节或尺寸搭配直接发公屏~',
        enabled: true,
      },
      {
        id: 'js_script_link2',
        category: '核心卖点',
        title: '2号链接电镀+马鞍皮+岩板卖点',
        content: '2号链接40/60/80/100cm可选、高178cm，不锈钢真空电镀+耐磨马鞍皮+整块真岩板底座，护衣不勾丝还不伤木地板！',
        enabled: true,
      },
      {
        id: 'js_script_detail',
        category: '互动留资',
        title: '引导发装修风格与墙宽',
        content: '装修是意式轻奢还是奶油风呀？把预留墙宽发在公屏上，主播直接帮你对比尺寸和颜色搭配~',
        enabled: true,
      },
    ],
    warmups: [
      { id: 'js_wu_1', category: '镜子功能', text: '那个镜子是固定的吗', enabled: true },
      { id: 'js_wu_2', category: '选款对比', text: '2号和1号有啥区别', enabled: true },
      { id: 'js_wu_3', category: '价格优惠', text: '3号多少钱', enabled: true },
      { id: 'js_wu_4', category: '价格优惠', text: '1号还有优惠吗', enabled: true },
      { id: 'js_wu_5', category: '材质工艺', text: '是不锈钢还是铁的', enabled: true },
      { id: 'js_wu_6', category: '材质工艺', text: '香槟金会掉色吗', enabled: true },
      { id: 'js_wu_7', category: '五金配件', text: '万向轮静音吗带刹车不', enabled: true },
      { id: 'js_wu_8', category: '底座稳固', text: '底座稳不稳', enabled: true },
      { id: 'js_wu_9', category: '材质工艺', text: '岩板压裂了包赔吗', enabled: true },
      { id: 'js_wu_10', category: '承重稳定', text: '挂满冬衣会晃吗', enabled: true },
      { id: 'js_wu_11', category: '尺寸规格', text: '80和100怎么选', enabled: true },
      { id: 'js_wu_12', category: '尺寸规格', text: '长风衣挂着拖地吗', enabled: true },
      { id: 'js_wu_13', category: '风格配色', text: '奶油风选哪个色', enabled: true },
      { id: 'js_wu_14', category: '颜色实拍', text: '看看奶白色', enabled: true },
      { id: 'js_wu_15', category: '颜色实拍', text: '看看香槟金细节', enabled: true },
      { id: 'js_wu_16', category: '安装使用', text: '收到要自己装吗', enabled: true },
      { id: 'js_wu_17', category: '物流发货', text: '几天能发货', enabled: true },
      { id: 'js_wu_18', category: '快递物流', text: '发什么快递', enabled: true },
      { id: 'js_wu_19', category: '售后保障', text: '有运费险吗', enabled: true },
    ],
    reminders: [
      {
        id: 'js_rem_1',
        title: '定时提醒：2号链接电镀+马鞍皮+岩板说明',
        content: '2号链接有40/60/80/100cm四种宽度可选，不锈钢真空电镀+马鞍皮+真岩板底盘，按需拍~',
        intervalMinutes: 5,
        enabled: false,
      },
    ],
  },
  {
    key: 'zhenlin_sideboard',
    label: '振林家具旗舰店（实木餐边柜 · 黑金岩板台面）',
    storeName: '振林家具旗舰店',
    description: '适用于振林家具旗舰店实木餐边柜直播间：黑金岩板台面/电力滑轨/灯带触摸开关/洞洞板/多尺寸及矮柜',
    titleKeywords: ['振林', '振林家具旗舰店'],
    systemPrompt: ZHENLIN_SYSTEM_PROMPT,
    warmupSystemPrompt: ZHENLIN_WARMUP_SYSTEM_PROMPT,
    products: [
      {
        id: 'zl_prod_2',
        linkNo: '2号链接',
        name: '振林实木餐边柜（黑金岩板台面 / 电力滑轨 / 灯带 / 洞洞板）',
        productType: '实木餐边柜',
        material: '实木柜体搭配1.2公分黑金岩板台面 + 电力滑轨（具体配置以SKU为准）',
        dimensions: '长度可选 1米 / 1.2米 / 1.4米 / 1.6米（直播口径高约1.75米，深约40cm，以SKU为准）',
        colors: '黑金岩板台面搭配实木/白色等色系（以SKU选项为准）',
        courier: '大件家具物流配送（以小黄车订单页为准）',
        shipFrom: '工厂直发（以订单详情页为准）',
        shipTime: '按订单先后发货，急用可先咨询客服',
        freeShipping: '物流运费及送装范围以小黄车详情页为准',
        installationInfo: '整装或师傅配送安装以所选SKU为准',
        afterSales: '签收开箱验货，物流破损联系客服核实补发',
        specs: '黑金岩板台面、灯带、触摸开关、洞洞板、矮柜/高柜等按链接与SKU区分',
        priceInfo: '今天活动及限时升级权益以直播间主播核对和小黄车结算页为准',
        shippingInfo: '大件护角加固发出，按链接详情享受售后保障',
        sellingPoints: '实木餐边柜+1.2公分加厚黑金岩板台面+电力滑轨+氛围灯带触摸开关+洞洞板高效收纳',
        enabled: true,
      },
    ],
    knowledgeDocs: [
      {
        id: 'zl_doc_core',
        category: '产品核心卖点',
        title: '振林实木餐边柜黑金岩板、电力滑轨与规格口径',
        tags: ['餐边柜', '黑金岩板', '电力滑轨', '灯带', '洞洞板', '矮柜', '1米', '1.4', '1.6'],
        content:
          '2号链接“1米”指柜体长度约1米（另有1.2/1.4/1.6米规格可选），参考口径高约1.75米、深约40厘米，具体尺寸与白色/实木配色、灯带条数及触摸开关、中间洞洞板、电力滑轨均按对应SKU配置为准。矮柜/边柜按直播间当前小黄车排序选购或让主播报号；今日拍指定链接是否有免费升级1.2公分黑金岩板和电力滑轨活动以直播间当前说明为准。',
        enabled: true,
      },
    ],
    faqs: [
      {
        id: 'zl_faq_size',
        category: '尺寸规格',
        question: '2号链接一米是指多少尺寸？1.4/1.6米有吗？矮柜在几号？',
        keywords: ['一米', '1米', '1.2', '1.4', '1.6', '尺寸', '矮柜', '几号', '多大'],
        answer: '亲，1米指柜长约1米(另有1.2/1.4/1.6米按SKU选)，参考高1.75m深40cm；矮柜按当前小黄车排序主播可报号~',
        enabled: true,
      },
      {
        id: 'zl_faq_board',
        category: '材质配置',
        question: '黑金岩板是哪一块？带洞洞板和触摸灯带吗？',
        keywords: ['黑金岩板', '岩板', '洞洞板', '灯带', '触摸', '滑轨'],
        answer: '亲，黑金岩板指台面岩板花色，中间洞洞板和灯带触摸开关配置按所选SKU区分，主播可以近景演示~',
        enabled: true,
      },
      {
        id: 'zl_faq_price',
        category: '价格优惠',
        question: '1.4最低到手多少钱？今天拍哪个有升级活动？',
        keywords: ['多少钱', '最低', '到手', '活动', '升级', '优惠'],
        answer: '亲，最低到手价及限时升级权益以今天小黄车结算页和主播核对为准，选好规格主播马上帮您报~',
        enabled: true,
      },
      {
        id: 'zl_faq_install',
        category: '安装物流',
        question: '收到需要安装吗？发什么快递？白色怎么选？',
        keywords: ['安装', '快递', '发货', '白色', '颜色', '破损'],
        answer: '亲，是否需要安装及白色等配色以您选的SKU为准，具体承运物流看订单页，收货如有破损联系客服补发~',
        enabled: true,
      },
    ],
    scripts: [
      {
        id: 'zl_script_1',
        category: '主推卖点',
        title: '实木餐边柜规格与配置引导',
        content: '振林实木餐边柜1米/1.2米/1.4米/1.6米全尺寸可选，黑金岩板台面+灯带+洞洞板实用收纳，想看哪个尺寸和配色直接发公屏~',
        enabled: true,
      },
    ],
    warmups: [
      { id: 'zl_wu_1', category: '找款报号', text: '矮柜在几号', enabled: true },
      { id: 'zl_wu_2', category: '价格优惠', text: '1.4最低到手多少', enabled: true },
      { id: 'zl_wu_3', category: '尺寸规格', text: '1.2和1.4怎么选', enabled: true },
      { id: 'zl_wu_4', category: '尺寸规格', text: '有1米的吗', enabled: true },
      { id: 'zl_wu_5', category: '尺寸规格', text: '深度多少过道够放吗', enabled: true },
      { id: 'zl_wu_6', category: '选款对比', text: '1号和2号区别在哪', enabled: true },
      { id: 'zl_wu_7', category: '材质工艺', text: '黑金岩板是哪一块', enabled: true },
      { id: 'zl_wu_8', category: '颜色实拍', text: '看看白色实拍', enabled: true },
      { id: 'zl_wu_9', category: '颜色实拍', text: '胡桃色会不会太深', enabled: true },
      { id: 'zl_wu_10', category: '五金配件', text: '抽屉轨道是静音的吗', enabled: true },
      { id: 'zl_wu_11', category: '功能收纳', text: '中间带洞洞板吗', enabled: true },
      { id: 'zl_wu_12', category: '安装服务', text: '送货上楼包安装吗', enabled: true },
      { id: 'zl_wu_13', category: '安装服务', text: '收到就能直接用吗', enabled: true },
      { id: 'zl_wu_14', category: '物流发货', text: '多久发货从哪发', enabled: true },
      { id: 'zl_wu_15', category: '价格优惠', text: '今天有什么活动', enabled: true },
      { id: 'zl_wu_16', category: '赠品活动', text: '下单有赠品送吗', enabled: true },
      { id: 'zl_wu_17', category: '延迟发货', text: '还在装修能晚点发吗', enabled: true },
      { id: 'zl_wu_18', category: '售后保障', text: '有运费险吗', enabled: true },
    ],
    reminders: [],
  },
];

export function getBuiltinStorePreset(key: BuiltinStorePresetKey): BuiltinStorePreset | undefined {
  return BUILTIN_STORE_PRESETS.find((item) => item.key === key);
}

function clonePresetArrays(preset: BuiltinStorePreset): {
  products: ProductItem[];
  knowledgeDocs: KnowledgeDocItem[];
  faqs: FaqItem[];
  scripts: QuickScriptItem[];
  warmups: WarmupTopicItem[];
  reminders: ReminderRule[];
} {
  return {
    products: preset.products.map((p) => ({ ...p, id: generateId('prod') })),
    knowledgeDocs: preset.knowledgeDocs.map((d) => ({
      ...d,
      id: generateId('doc'),
      tags: [...(d.tags || [])],
    })),
    faqs: preset.faqs.map((f) => ({
      ...f,
      id: generateId('faq'),
      keywords: [...(f.keywords || [])],
    })),
    scripts: preset.scripts.map((s) => ({ ...s, id: generateId('script') })),
    warmups: preset.warmups.map((w) => ({ ...w, id: generateId('warmup') })),
    reminders: preset.reminders.map((r) => ({ ...r, id: generateId('rem') })),
  };
}

export function applyBuiltinStorePresetToState(
  state: AssistantStateBundle,
  presetKey: BuiltinStorePresetKey,
): AssistantStateBundle {
  const preset = getBuiltinStorePreset(presetKey);
  if (!preset) return state;

  const cloned = clonePresetArrays(preset);
  const nextLlmConfig = {
    ...state.llmConfig,
    systemPrompt: preset.systemPrompt,
    warmupSystemPrompt: preset.warmupSystemPrompt,
  };

  const nextStores: StoreProfile[] = (state.stores || []).map((store) => {
    if (store.id !== state.activeStoreId) return store;
    const mergedKeywords = Array.from(
      new Set([
        ...(store.matchRules?.titleKeywords || []),
        ...preset.titleKeywords.filter(Boolean),
      ]),
    );
    return {
      ...store,
      matchRules: {
        roomIds: [...(store.matchRules?.roomIds || [])],
        titleKeywords: mergedKeywords.length > 0 ? mergedKeywords : [...preset.titleKeywords],
        urlPatterns: [...(store.matchRules?.urlPatterns || [])],
      },
      products: cloned.products,
      knowledgeDocs: cloned.knowledgeDocs,
      faqs: cloned.faqs,
      scripts: cloned.scripts,
      warmups: cloned.warmups,
      reminders: cloned.reminders,
      llmOverride: {
        ...store.llmOverride,
        systemPrompt: preset.systemPrompt,
        warmupSystemPrompt: preset.warmupSystemPrompt,
      },
    };
  });

  return {
    ...state,
    llmConfig: nextLlmConfig,
    products: cloned.products,
    knowledgeDocs: cloned.knowledgeDocs,
    faqs: cloned.faqs,
    scripts: cloned.scripts,
    warmups: cloned.warmups,
    reminders: cloned.reminders,
    stores: nextStores,
  };
}

export function applyBuiltinWarmupsOnlyToState(
  state: AssistantStateBundle,
  presetKey: BuiltinStorePresetKey,
): AssistantStateBundle {
  const preset = getBuiltinStorePreset(presetKey);
  if (!preset) return state;

  const clonedWarmups = preset.warmups.map((w) => ({ ...w, id: generateId('warmup') }));
  const nextLlmConfig = {
    ...state.llmConfig,
    warmupSystemPrompt: preset.warmupSystemPrompt,
  };
  const nextStores: StoreProfile[] = (state.stores || []).map((store) =>
    store.id === state.activeStoreId
      ? {
          ...store,
          warmups: clonedWarmups,
          llmOverride: {
            ...store.llmOverride,
            warmupSystemPrompt: preset.warmupSystemPrompt,
          },
        }
      : store,
  );
  return {
    ...state,
    warmups: clonedWarmups,
    llmConfig: nextLlmConfig,
    stores: nextStores,
  };
}

export const LEGACY_BUILTIN_WARMUP_RULES: Array<{
  pattern: RegExp;
  category: string;
  replacement: string;
}> = [
  { pattern: /不锈钢真空电镀杆和马鞍皮缝线/, category: '材质工艺', replacement: '看看香槟金细节' },
  { pattern: /现场敲一敲底座真岩板.*马鞍皮/, category: '材质工艺', replacement: '底座稳不稳好打理吗' },
  { pattern: /多挂几件厚羊绒大衣和羽绒服试一下/, category: '承重稳定', replacement: '挂满冬衣会晃吗' },
  { pattern: /挂钩和焊点位置光不光滑/, category: '护衣细节', replacement: '挂钩会勾坏羊绒吗' },
  { pattern: /120cm\s*左右的长款大衣\/长裙上去.*拖地/, category: '尺寸规格', replacement: '长风衣挂着拖地吗' },
  { pattern: /香槟金、枪灰和奶白色放一起对比下色泽/, category: '风格配色', replacement: '看看香槟金和奶白' },
  { pattern: /加厚防滑静音垫.*实木地板/, category: '地板保护', replacement: '会刮花木地板吗' },
  { pattern: /高清防爆镜吗.*照全身显瘦变形不/, category: '镜子功能', replacement: '那个镜子是固定的吗' },
  { pattern: /需要用电钻打孔吗.*女生大概几分钟/, category: '安装使用', replacement: '收到要自己装吗' },
  { pattern: /快递途中不小心压裂了包不包赔|岩板挺重的.*压裂了/, category: '售后保障', replacement: '岩板压裂了包赔吗' },
  { pattern: /白蜡木跟胡桃木哪个纹路更清晰/, category: '材质实拍', replacement: '白蜡木和胡桃木看对比' },
  { pattern: /环保水性漆收到打开会有刺鼻味道吗/, category: '环保味道', replacement: '刚拆开有味道吗' },
  { pattern: /4号链接的高清防爆穿衣镜顺滑旋转一下.*另一边/, category: '镜子演示', replacement: '镜子能换另一边吗' },
  { pattern: /卧室门后墙宽只有\s*1米3.*3号还是\s*4号/, category: '尺寸对比', replacement: '1米2占地多大' },
  { pattern: /白色实木款.*切近镜头看下漆面质感/, category: '颜色实拍', replacement: '看看白色实拍' },
  { pattern: /乡镇或没电梯的楼梯房包上门安装吗/, category: '安装确认', replacement: '乡镇楼梯房包安装吗' },
  { pattern: /冬天厚羽绒服和长羊绒大衣比较多.*横杆和底盘/, category: '承重实测', replacement: '能挂多少件厚衣服' },
  { pattern: /冲\s*10万粉丝下单有哪些赠品/, category: '赠品活动', replacement: '今天下单送什么' },
  { pattern: /新房还在刷漆通风要下个月才入住/, category: '延迟发货', replacement: '还在装修能晚点发吗' },
  { pattern: /大件运费险是快递小哥免费上门取件吗/, category: '运费险售后', replacement: '退货包运费吗' },
  { pattern: /想要下面带抽屉、不带镜子的款应该看几号/, category: '选款对比', replacement: '3号和4号差在哪' },
  { pattern: /4号带镜款和\s*65号链接搭配一起放主卧/, category: '搭配优惠', replacement: '买两件有优惠吗' },
  { pattern: /近景展示一下黑金岩板台面和电力滑轨/, category: '材质工艺', replacement: '黑金岩板是哪一块' },
  { pattern: /2号链接中间带洞洞板和灯带吗.*1米2和1米4/, category: '尺寸规格', replacement: '1.2和1.4怎么选' },
  { pattern: /餐边柜收到需要自己安装还是整装上门.*矮柜/, category: '找款报号', replacement: '矮柜在几号' },
];

export function isLegacyBuiltinWarmupText(text: string): boolean {
  const clean = String(text || '').trim();
  if (!clean) return false;
  return LEGACY_BUILTIN_WARMUP_RULES.some((rule) => rule.pattern.test(clean));
}

function normWarmupMigrationKey(text: string): string {
  return String(text || '')
    .toLowerCase()
    .replace(/[\s~～!！?？,，.。、:：;；"'“”‘’()（）[\]【】\-—_·/]+/g, '')
    .trim();
}

export function migrateLegacyWarmupsInList(warmups: WarmupTopicItem[]): {
  warmups: WarmupTopicItem[];
  replacedCount: number;
} {
  let replacedCount = 0;
  const seen = new Set<string>();
  const out: WarmupTopicItem[] = [];

  for (const item of warmups || []) {
    if (!item) continue;
    const rawText = String(item.text || '').trim();
    if (!rawText) continue;
    const matchedRule = LEGACY_BUILTIN_WARMUP_RULES.find((rule) => rule.pattern.test(rawText));
    const nextText = matchedRule ? matchedRule.replacement : rawText;
    const nextCat = matchedRule ? item.category || matchedRule.category : item.category;
    if (matchedRule) replacedCount += 1;
    const key = normWarmupMigrationKey(nextText);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(
      matchedRule
        ? { ...item, category: nextCat, text: nextText }
        : item,
    );
  }

  return { warmups: out, replacedCount };
}

export function migrateLegacyBuiltinWarmupsInState(state: AssistantStateBundle): {
  state: AssistantStateBundle;
  replacedCount: number;
} {
  let replacedCount = 0;
  const topRes = migrateLegacyWarmupsInList(state.warmups || []);
  replacedCount += topRes.replacedCount;

  const nextStores = (state.stores || []).map((store) => {
    const storeRes = migrateLegacyWarmupsInList(store.warmups || []);
    replacedCount += storeRes.replacedCount;
    return storeRes.replacedCount > 0 ? { ...store, warmups: storeRes.warmups } : store;
  });

  if (replacedCount === 0) {
    return { state, replacedCount: 0 };
  }

  const activeStore = nextStores.find((s) => s.id === state.activeStoreId);
  return {
    state: {
      ...state,
      warmups: activeStore ? activeStore.warmups.map((w) => ({ ...w })) : topRes.warmups,
      stores: nextStores,
    },
    replacedCount,
  };
}
