export const GEOGRAPHY_HOTWORDS: readonly string[] = [
  '喀斯特',
  '雅丹',
  '丹霞',
  '黄土高原',
  '胡焕庸线',
  '厄尔尼诺',
  '拉尼娜',
  '沃克环流',
  '副热带高气压带',
  '地转偏向力',
  '晨昏线',
  '黄赤交角',
  '垂直自然带',
  '锋面气旋',
  '莫霍界面',
  '古登堡界面',
  '珠穆朗玛峰',
  '横断山脉',
  '喜马拉雅',
  '科迪勒拉',
  '安第斯山脉',
  '地中海气候',
  '温带季风气候',
  '热力环流',
  '逆温层',
  '冲积扇',
  '三角洲',
  '河曲',
  '牛轭湖',
  '背斜',
  '向斜',
  '断层',
  '冰川槽谷',
  '海蚀崖',
  '雪线',
  '林线',
  '季风洋流',
  '信风带',
  '西风带',
  '极地东风带',
  '赤道低气压带',
  '副极地低气压带',
  '冷锋',
  '暖锋',
  '准静止锋',
  '水汽输送',
  '下渗',
  '地表径流',
  '太阳直射点',
  '昼夜长短',
  '正午太阳高度',
  '中心地理论',
  '等高线',
  '经纬网',
  '比例尺'
]

const PROMPT_PREFIX = '地理术语参考：'
const MAX_PROMPT_BYTES = 200

export function buildOpenAiHotwordPrompt(
  hotwords: readonly string[],
  maxBytes = MAX_PROMPT_BYTES
): string | undefined {
  const encoder = new TextEncoder()
  let prompt = PROMPT_PREFIX
  const seen = new Set<string>()
  for (const raw of hotwords) {
    const term = raw.trim()
    if (!term || seen.has(term)) {
      continue
    }
    seen.add(term)
    const candidate = `${prompt}${prompt === PROMPT_PREFIX ? '' : '、'}${term}`
    if (encoder.encode(candidate).byteLength > maxBytes) {
      break
    }
    prompt = candidate
  }
  return prompt === PROMPT_PREFIX ? undefined : prompt
}

function isSupportedBailianHotword(term: string): boolean {
  let hasNonAscii = false
  let codePointCount = 0
  for (let index = 0; index < term.length;) {
    const codePoint = term.codePointAt(index) ?? 0
    if (codePoint > 0x7f) {
      hasNonAscii = true
    }
    codePointCount += 1
    index += codePoint > 0xff_ff ? 2 : 1
  }
  if (hasNonAscii) {
    return codePointCount <= 15
  }
  return term.split(/\s+/).length <= 7
}

export function buildBailianVocabulary(
  hotwords: readonly string[],
  weight = 4
): Record<string, number> {
  const entries = new Map<string, number>()
  for (const raw of hotwords) {
    const term = raw.normalize('NFKC').trim().replaceAll(/\s+/g, ' ')
    if (!term || !isSupportedBailianHotword(term) || entries.has(term)) {
      continue
    }
    entries.set(term, weight)
    if (entries.size >= 2000) {
      break
    }
  }
  return Object.fromEntries(entries)
}
