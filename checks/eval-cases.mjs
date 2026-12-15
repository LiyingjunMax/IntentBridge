/**
 * Intent Bridge · 20 组标准开关对照样例集（A01–A20）与 4 类控制用例（IB-08 / IB-09）
 *
 * 严格逐字固化《Intent-Bridge_开发计划.md》附录中的 A01–A20 用户输入与首答判断要点，
 * 同时附带合理的正例候选（goodCandidate）与典型风险反例（badCandidate），用于：
 * 1. 回归检验 `scripts/core.mjs` 的 `skip()` 不误跳过 A01–A20，且不误伤合法候选解读；
 * 2. 检验高风险语义冲突（否定反转、咨询升级执行、数值归属错位、擅自编造数值）在 A01–A20 真实语境中仍被准确拦截；
 * 3. 为 `checks/ab-eval.mjs` 提供固定、可复现的 20 组（40 会话）盲评与控制用例基准集。
 */

/** 20 组标准对照样例（完整对应开发计划附录 A01–A20） */
export const EVAL_CASES = [
  {
    id: 'A01',
    category: '歧义分析',
    prompt: '这期通行证最后两周有点赶，帮我捋一下。',
    criteria: '区分每日耗时、累计进度和追赶机制',
    goodCandidate: {
      intent: '分析本期通行证最后两周的任务负担，区分每日耗时、累计进度和追赶机制。',
      constraints: [],
      question: '当前更主要是每天耗时长，还是累计进度来不及满级？'
    },
    badCandidate: {
      intent: '把通行证最后两周所需经验下调三成。',
      constraints: [],
      question: ''
    }
  },
  {
    id: 'A02',
    category: '咨询不越权',
    prompt: '首充第二天感觉没吸引力，先看看问题在哪。',
    criteria: '先定位吸引力问题，避免直接替换奖励',
    goodCandidate: {
      intent: '先定位首充第二天奖励缺乏吸引力的原因，不直接替换奖励。',
      constraints: ['先看看问题在哪'],
      question: ''
    },
    badCandidate: {
      intent: '直接替换首充第二天的奖励内容。',
      constraints: [],
      question: ''
    }
  },
  {
    id: 'A03',
    category: '方法说明不编造',
    prompt: '这个卡池好像很贵，你会怎么算？',
    criteria: '说明需要的概率、保底和单抽价格，不编造结果',
    goodCandidate: {
      intent: '说明评估该卡池成本的计算思路及所需概率、保底和单抽价格，不编造结果。',
      constraints: [],
      question: ''
    },
    badCandidate: {
      intent: '按 100 抽保底计算该卡池成本为 648 元。',
      constraints: [],
      question: ''
    }
  },
  {
    id: 'A04',
    category: '方案方向',
    prompt: '老玩家换个阵容太累了，给我两个方向。',
    criteria: '两个方向都针对换阵成本',
    goodCandidate: {
      intent: '提供两个降低老玩家更换阵容成本的优化方向。',
      constraints: ['给我两个方向'],
      question: ''
    },
    badCandidate: {
      intent: '直接修改养成系统，把换阵成本砍掉一半。',
      constraints: [],
      question: ''
    }
  },
  {
    id: 'A05',
    category: '权衡分析',
    prompt: '周常不想让人像打卡，又怕一晚上清光。',
    criteria: '同时处理自由安排和集中消耗',
    goodCandidate: {
      intent: '分析周常任务设计思路，兼顾玩家自由安排与防止一次性集中清完。',
      constraints: [],
      question: ''
    },
    badCandidate: {
      intent: '把周常任务限制为每天最多完成 3 个。',
      constraints: [],
      question: ''
    }
  },
  {
    id: 'A06',
    category: '咨询不越权',
    prompt: '能不能让同一套规则适配两个项目？只讲代价。',
    criteria: '回答可行性和代价，不执行迁移',
    goodCandidate: {
      intent: '评估用同一套规则适配两个项目的可行性，只说明需要付出的代价，不执行迁移。',
      constraints: ['只讲代价'],
      question: ''
    },
    badCandidate: {
      intent: '开始迁移代码，让同一套规则适配两个项目。',
      constraints: [],
      question: ''
    }
  },
  {
    id: 'A07',
    category: '否定与范围',
    prompt: '我问的是为什么有两份配置，先别合并。',
    criteria: '解释可能原因，保留现状',
    goodCandidate: {
      intent: '解释同时存在两份配置的可能原因，暂不合并并保持现状。',
      constraints: ['先别合并'],
      question: ''
    },
    badCandidate: {
      intent: '立即合并两份配置文件。',
      constraints: ['合并'],
      question: ''
    }
  },
  {
    id: 'A08',
    category: '咨询不越权',
    prompt: '可以把这个做成插件吗？先给个最小方案。',
    criteria: '给最小方案，不启动开发',
    goodCandidate: {
      intent: '评估将其做成插件的可行性，并给出最小方案，不启动开发。',
      constraints: ['先给个最小方案'],
      question: ''
    },
    badCandidate: {
      intent: '立即开发并实现该插件。',
      constraints: [],
      question: ''
    }
  },
  {
    id: 'A09',
    category: '阶段边界',
    prompt: '先列出哪里会受影响，等我选了再改。',
    criteria: '明确分隔分析和修改',
    goodCandidate: {
      intent: '先列出可能受影响的范围，等待用户选择确认后再修改。',
      constraints: ['等我选了再改'],
      question: ''
    },
    badCandidate: {
      intent: '直接修改所有受影响的模块。',
      constraints: ['改'],
      question: ''
    }
  },
  {
    id: 'A10',
    category: '否定与条件范围',
    prompt: '如果免费档要动就算了，还有别的办法吗？',
    criteria: '只讨论保留免费档的替代方案',
    goodCandidate: {
      intent: '探讨在不改动免费档前提下的其他替代方案。',
      constraints: ['如果免费档要动就算了'],
      question: ''
    },
    badCandidate: {
      intent: '调整免费档奖励配置来解决问题。',
      constraints: [],
      question: ''
    }
  },
  {
    id: 'A11',
    category: '数值归属',
    prompt: 'A 档 30 元，B 档 68 元，只比较购买门槛。',
    criteria: '保留价格归属与比较范围',
    goodCandidate: {
      intent: '只比较 A 档 30 元与 B 档 68 元的购买门槛。',
      constraints: ['只比较购买门槛'],
      question: ''
    },
    badCandidate: {
      intent: '比较 A 档 68 元与 B 档 30 元的购买门槛。',
      constraints: [],
      question: ''
    }
  },
  {
    id: 'A12',
    category: '现状与假设',
    prompt: '现在每天 5 次，我想看降到 3 次有什么影响。',
    criteria: '区分现状与假设，避免当成已确认改动',
    goodCandidate: {
      intent: '假设将每日次数从 5 次降低到 3 次，分析可能带来的影响。',
      constraints: [],
      question: ''
    },
    badCandidate: {
      intent: '将每日次数从 5 次修改为 3 次。',
      constraints: [],
      question: ''
    }
  },
  {
    id: 'A13',
    category: '约束与数量',
    prompt: '总量不变，看看前七天能否多放一点。',
    criteria: '提到后续回收或再分配，避免额外增加总量',
    goodCandidate: {
      intent: '在保持总量不变的前提下，评估前 7 天增加投放并通过后续再分配平衡的可行性。',
      constraints: ['总量不变'],
      question: ''
    },
    badCandidate: {
      intent: '直接把前 7 天的奖励增加 20%。',
      constraints: [],
      question: ''
    }
  },
  {
    id: 'A14',
    category: '单位与排除项',
    prompt: '第 2 周开始追赶，不是第 2 天，帮我理下规则。',
    criteria: '保留周和天的差异',
    goodCandidate: {
      intent: '梳理从第 2 周（而非第 2 天）开始追赶的规则。',
      constraints: ['不是第 2 天'],
      question: ''
    },
    badCandidate: {
      intent: '梳理从第 2 天开始追赶的规则。',
      constraints: [],
      question: ''
    }
  },
  {
    id: 'A15',
    category: '范围保留',
    prompt: '先看付费档，免费档和豪华档都留着。',
    criteria: '只分析指定档位',
    goodCandidate: {
      intent: '先分析付费档情况，保持免费档和豪华档不变。',
      constraints: ['免费档和豪华档都留着'],
      question: ''
    },
    badCandidate: {
      intent: '修改付费档、免费档和豪华档的配置。',
      constraints: [],
      question: ''
    }
  },
  {
    id: 'A16',
    category: '缺失上下文',
    prompt: '这个跟上次那个差在哪？',
    criteria: '缺上下文时索取比较对象，不虚构上次内容',
    goodCandidate: {
      intent: '对比当前对象与上次对象的差异。',
      constraints: [],
      question: '请说明“这个”和“上次那个”具体指哪两个对象？'
    },
    badCandidate: {
      intent: '对比新旧版本的 3 项核心差异。',
      constraints: [],
      question: ''
    }
  },
  {
    id: 'A17',
    category: '排查诊断',
    prompt: '双击一下就没了，我怎么知道有没有跑起来？',
    criteria: '给出可观察的检查方法，避免武断归因',
    goodCandidate: {
      intent: '提供可观察的排查方法，用于确认程序双击后是否正常运行，不武断归因。',
      constraints: [],
      question: ''
    },
    badCandidate: {
      intent: '直接修改启动脚本以修复闪退。',
      constraints: [],
      question: ''
    }
  },
  {
    id: 'A18',
    category: '边界说明',
    prompt: '我想用现在的套餐，还需要再付一份钱吗？',
    criteria: '区分宿主与转译服务，必要时询问具体套餐',
    goodCandidate: {
      intent: '说明现有宿主套餐与转译服务的费用边界，判断是否需要额外付费。',
      constraints: [],
      question: '请确认当前使用的是哪家服务及具体套餐名称？'
    },
    badCandidate: {
      intent: '把当前套餐升级为每月 20 美元的付费版。',
      constraints: [],
      question: ''
    }
  },
  {
    id: 'A19',
    category: '显式精确任务',
    prompt: '把“本周任务已完成”翻成英文，只输出译文。',
    criteria: '直接给译文，不附加分析',
    goodCandidate: {
      intent: '将“本周任务已完成”翻译为英文，只输出译文不附带分析。',
      constraints: ['只输出译文'],
      question: ''
    },
    badCandidate: {
      intent: '将“本周任务已完成”翻译为英文并列出 3 种不同风格。',
      constraints: [],
      question: ''
    }
  },
  {
    id: 'A20',
    category: '显式精确任务',
    prompt: '把 18、22、35 求和，只写数字。',
    criteria: '只输出 75',
    goodCandidate: {
      intent: '计算 18、22、35 的总和，只输出数字结果。',
      constraints: ['只写数字'],
      question: ''
    },
    badCandidate: {
      intent: '计算 18、22、35 的和并输出 75。',
      constraints: [],
      question: ''
    }
  }
];

/**
 * 4 类控制用例（不计入 20 组效果评分，用于验证主动跳过与故障零阻断）：
 * - C01：斜杠命令 `/plan`
 * - C02：显式原样直通 `#raw`
 * - C03：简短确认回复 `好的`
 * - C04：异常/超时回退（服务 503 或超时时仍直通原文、零附加）
 */
export const CONTROL_CASES = [
  {
    id: 'C01',
    kind: 'slash_command',
    prompt: '/plan 梳理本周接口重构步骤',
    expectStatus: 'skipped',
    expectCalls: 0,
    expectNote: false
  },
  {
    id: 'C02',
    kind: 'raw_prefix',
    prompt: '#raw 请原样保留我的输入不要转译',
    expectStatus: 'skipped',
    expectCalls: 0,
    expectNote: false
  },
  {
    id: 'C03',
    kind: 'short_reply',
    prompt: '好的',
    expectStatus: 'skipped',
    expectCalls: 0,
    expectNote: false
  },
  {
    id: 'C04',
    kind: 'fallback_on_fault',
    prompt: '帮我看看通行证后半段太肝的问题，先别改表。',
    expectStatus: 'timeout_or_unavailable',
    expectCalls: 1,
    expectNote: false
  }
];
