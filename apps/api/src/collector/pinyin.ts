import { stripVersionSuffix } from '@vodhub/shared';
import { PINYIN_SYLLABLES, PINYIN_TABLE_B64 } from './pinyin-data.ts';

const CJK_START = 0x4e00;
const CJK_END = 0x9fff;
const CJK_COUNT = CJK_END - CJK_START + 1;

/**
 * 常见影视片名多音词读音覆盖（仅覆盖单字表默认读音与常见影视片名读音不同的高频词）。
 * 值用空格分隔与词等长的无声调拼音。
 */
const PHRASE_LIST: ReadonlyArray<readonly [string, string]> = [
  // 长 (default: chang -> zhang)
  ['成长', 'cheng zhang'],
  ['长大', 'zhang da'],
  ['生长', 'sheng zhang'],
  ['校长', 'xiao zhang'],
  ['局长', 'ju zhang'],
  ['船长', 'chuan zhang'],
  ['部长', 'bu zhang'],
  ['厂长', 'chang zhang'],
  ['家长', 'jia zhang'],
  ['队长', 'dui zhang'],
  ['院长', 'yuan zhang'],
  ['师长', 'shi zhang'],
  ['班长', 'ban zhang'],
  ['首长', 'shou zhang'],
  ['村长', 'cun zhang'],
  ['镇长', 'zhen zhang'],
  ['县长', 'xian zhang'],
  ['市长', 'shi zhang'],
  ['省长', 'sheng zhang'],
  ['族长', 'zu zhang'],
  ['道长', 'dao zhang'],
  ['长辈', 'zhang bei'],
  ['长官', 'zhang guan'],
  ['长老', 'zhang lao'],
  ['长子', 'zhang zi'],
  ['长女', 'zhang nü'],
  // 重 (default: zhong -> chong)
  ['重庆', 'chong qing'],
  ['重返', 'chong fan'],
  ['重生', 'chong sheng'],
  ['重逢', 'chong feng'],
  ['重来', 'chong lai'],
  ['重启', 'chong qi'],
  ['重塑', 'chong su'],
  ['重燃', 'chong ran'],
  ['重回', 'chong hui'],
  ['重建', 'chong jian'],
  ['重演', 'chong yan'],
  ['重新', 'chong xin'],
  ['重复', 'chong fu'],
  ['重温', 'chong wen'],
  ['重现', 'chong xian'],
  ['重叠', 'chong die'],
  ['重聚', 'chong ju'],
  ['双重', 'shuang chong'],
  ['三重', 'san chong'],
  ['多重', 'duo chong'],
  ['九重', 'jiu chong'],
  ['千重', 'qian chong'],
  ['万重', 'wan chong'],
  // 乐 (default: le -> yue)
  ['音乐', 'yin yue'],
  ['乐队', 'yue dui'],
  ['乐章', 'yue zhang'],
  ['乐器', 'yue qi'],
  ['乐团', 'yue tuan'],
  ['乐谱', 'yue pu'],
  ['配乐', 'pei yue'],
  ['民乐', 'min yue'],
  ['声乐', 'sheng yue'],
  ['奏乐', 'zou yue'],
  ['古乐', 'gu yue'],
  ['仙乐', 'xian yue'],
  ['礼乐', 'li yue'],
  // 行 (default: xing -> hang)
  ['银行', 'yin hang'],
  ['同行', 'tong hang'],
  ['行业', 'hang ye'],
  ['排行', 'pai hang'],
  ['行家', 'hang jia'],
  ['行当', 'hang dang'],
  ['内行', 'nei hang'],
  ['外行', 'wai hang'],
  ['商行', 'shang hang'],
  ['洋行', 'yang hang'],
  ['琴行', 'qin hang'],
  ['央行', 'yang hang'],
  ['分行', 'fen hang'],
  ['总行', 'zong hang'],
  // 传 (default: chuan -> zhuan)
  ['传记', 'zhuan ji'],
  ['自传', 'zi zhuan'],
  ['外传', 'wai zhuan'],
  ['前传', 'qian zhuan'],
  ['后传', 'hou zhuan'],
  ['别传', 'bie zhuan'],
  ['正传', 'zheng zhuan'],
  ['列传', 'lie zhuan'],
  ['本传', 'ben zhuan'],
  ['小传', 'xiao zhuan'],
  ['大传', 'da zhuan'],
  ['新传', 'xin zhuan'],
  ['续传', 'xu zhuan'],
  ['侠传', 'xia zhuan'],
  ['英雄传', 'ying xiong zhuan'],
  ['水浒传', 'shui hu zhuan'],
  ['白蛇传', 'bai she zhuan'],
  ['甄嬛传', 'zhen huan zhuan'],
  ['甄嬛', 'zhen huan'],
  ['如懿传', 'ru yi zhuan'],
  ['藏海传', 'zang hai zhuan'],
  // 藏 (default: cang -> zang)
  ['西藏', 'xi zang'],
  ['藏海', 'zang hai'],
  ['藏族', 'zang zu'],
  ['藏地', 'zang di'],
  ['青藏', 'qing zang'],
  ['川藏', 'chuan zang'],
  ['宝藏', 'bao zang'],
  ['矿藏', 'kuang zang'],
  ['大藏', 'da zang'],
  ['三藏', 'san zang'],
  // 朝 (default: chao -> zhao)
  ['朝阳', 'zhao yang'],
  ['朝霞', 'zhao xia'],
  ['朝露', 'zhao lu'],
  ['朝夕', 'zhao xi'],
  ['今朝', 'jin zhao'],
  ['一朝', 'yi zhao'],
  ['朝九晚五', 'zhao jiu wan wu'],
  ['朝思暮想', 'zhao si mu xiang'],
  // 角 (default: jiao -> jue)
  ['主角', 'zhu jue'],
  ['配角', 'pei jue'],
  ['角色', 'jue se'],
  ['名角', 'ming jue'],
  ['女角', 'nü jue'],
  ['男角', 'nan jue'],
  ['丑角', 'chou jue'],
  ['旦角', 'dan jue'],
  ['角逐', 'jue zhu'],
  ['角力', 'jue li'],
  // 强 / 弹 / 觉 / 都 / 省 / 还 / 着 / 校 / 便 / 降 / 调 / 曝 / 薄
  ['倔强', 'jue jiang'],
  ['子弹', 'zi dan'],
  ['炸弹', 'zha dan'],
  ['导弹', 'dao dan'],
  ['核弹', 'he dan'],
  ['弹幕', 'dan mu'],
  ['弹药', 'dan yao'],
  ['弹道', 'dan dao'],
  ['炮弹', 'pao dan'],
  ['枪弹', 'qiang dan'],
  ['原子弹', 'yuan zi dan'],
  ['手榴弹', 'shou liu dan'],
  ['睡觉', 'shui jiao'],
  ['午觉', 'wu jiao'],
  ['懒觉', 'lan jiao'],
  ['都市', 'du shi'],
  ['首都', 'shou du'],
  ['京都', 'jing du'],
  ['古都', 'gu du'],
  ['帝都', 'di du'],
  ['神都', 'shen du'],
  ['成都', 'cheng du'],
  ['魔都', 'mo du'],
  ['大都', 'da du'],
  ['都会', 'du hui'],
  ['国都', 'guo du'],
  ['都城', 'du cheng'],
  ['花都', 'hua du'],
  ['雾都', 'wu du'],
  ['反省', 'fan xing'],
  ['自省', 'zi xing'],
  ['省悟', 'xing wu'],
  ['还珠', 'huan zhu'],
  ['归还', 'gui huan'],
  ['偿还', 'chang huan'],
  ['返还', 'fan huan'],
  ['退还', 'tui huan'],
  ['还钱', 'huan qian'],
  ['还债', 'huan zhai'],
  ['还魂', 'huan hun'],
  ['还阳', 'huan yang'],
  ['还乡', 'huan xiang'],
  ['还俗', 'huan su'],
  ['还手', 'huan shou'],
  ['还击', 'huan ji'],
  ['生还', 'sheng huan'],
  ['着迷', 'zhao mi'],
  ['着火', 'zhao huo'],
  ['着魔', 'zhao mo'],
  ['着急', 'zhao ji'],
  ['睡着', 'shui zhao'],
  ['执着', 'zhi zhuo'],
  ['穿着', 'chuan zhuo'],
  ['沉着', 'chen zhuo'],
  ['着陆', 'zhuo lu'],
  ['着落', 'zhuo luo'],
  ['着装', 'zhuo zhuang'],
  ['校对', 'jiao dui'],
  ['校正', 'jiao zheng'],
  ['便宜', 'pian yi'],
  ['投降', 'tou xiang'],
  ['降服', 'xiang fu'],
  ['降伏', 'xiang fu'],
  ['降魔', 'xiang mo'],
  ['降龙', 'xiang long'],
  ['降妖', 'xiang yao'],
  ['调查', 'diao cha'],
  ['调动', 'diao dong'],
  ['调度', 'diao du'],
  ['调遣', 'diao qian'],
  ['调兵', 'diao bing'],
  ['低调', 'di diao'],
  ['高调', 'gao diao'],
  ['单调', 'dan diao'],
  ['情调', 'qing diao'],
  ['格调', 'ge diao'],
  ['曲调', 'qu diao'],
  ['音调', 'yin diao'],
  ['声调', 'sheng diao'],
  ['曝光', 'bao guang'],
  ['薄荷', 'bo he'],
  ['薄弱', 'bo ruo'],
  ['薄情', 'bo qing'],
  ['薄命', 'bo ming'],
  ['单薄', 'dan bo'],
  ['刻薄', 'ke bo'],
  ['轻薄', 'qing bo'],
  ['淡薄', 'dan bo'],
];

let tableBuf: Uint8Array | null = null;
let phraseMap: Map<string, string[]> | null = null;
let maxPhraseLen = 0;

function ensureLoaded() {
  if (!tableBuf) tableBuf = Buffer.from(PINYIN_TABLE_B64, 'base64');
  if (!phraseMap) {
    phraseMap = new Map();
    for (const [word, reading] of PHRASE_LIST) {
      phraseMap.set(word, reading.split(' '));
      if (word.length > maxPhraseLen) maxPhraseLen = word.length;
    }
  }
}

function charPinyin(code: number): string | null {
  if (code >= CJK_START && code <= CJK_END) {
    const i = code - CJK_START;
    const lo = tableBuf![i]!;
    const hi = (tableBuf![CJK_COUNT + (i >> 3)]! >> (i & 7)) & 1;
    const idx = lo | (hi << 8);
    return idx > 0 ? PINYIN_SYLLABLES[idx - 1]! : null;
  }
  if (code === 0x3007) return 'ling'; // 〇
  return null;
}

/** 生成片名的全拼和首字母，供搜索与合并匹配复用 */
export function titlePinyin(title: string) {
  const plain = stripVersionSuffix(title).replace(/[\s\p{P}\p{S}]/gu, '');
  if (!plain) return { full: '', initials: '' };
  ensureLoaded();

  let full = '';
  let initials = '';
  let nonZh = '';
  const flushNonZh = () => {
    if (!nonZh) return;
    const lower = nonZh.toLowerCase();
    full += lower;
    initials += lower;
    nonZh = '';
  };

  let i = 0;
  while (i < plain.length) {
    let matched: string[] | undefined;
    let matchedLen = 0;
    const limit = Math.min(maxPhraseLen, plain.length - i);
    for (let len = limit; len >= 2; len--) {
      const hit = phraseMap!.get(plain.slice(i, i + len));
      if (hit) {
        matched = hit;
        matchedLen = len;
        break;
      }
    }
    if (matched) {
      flushNonZh();
      for (const s of matched) {
        full += s;
        initials += s[0]!;
      }
      i += matchedLen;
      continue;
    }

    const code = plain.charCodeAt(i);
    const py = charPinyin(code);
    if (py) {
      flushNonZh();
      full += py;
      initials += py[0]!;
      i++;
      continue;
    }

    // 处理代理对（增补平面字符），按非中文连续片段保留
    const cp = plain.codePointAt(i)!;
    const step = cp > 0xffff ? 2 : 1;
    nonZh += plain.slice(i, i + step);
    i += step;
  }
  flushNonZh();
  return { full, initials };
}
