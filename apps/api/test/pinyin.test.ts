import { describe, expect, it } from 'vitest';
import { titlePinyin } from '../src/collector/pinyin.ts';

describe('titlePinyin', () => {
  it('生成常见中文片名的全拼与首字母，并去除版本后缀与标点', () => {
    expect(titlePinyin('流浪地球')).toEqual({ full: 'liulangdiqiu', initials: 'lldq' });
    expect(titlePinyin('流浪地球 [国语版]')).toEqual({ full: 'liulangdiqiu', initials: 'lldq' });
    expect(titlePinyin('流浪地球 HD')).toEqual({ full: 'liulangdiqiu', initials: 'lldq' });
    expect(titlePinyin('三体：黑暗森林')).toEqual({ full: 'santiheiansenlin', initials: 'sthasl' });
    expect(titlePinyin('长河')).toEqual({ full: 'changhe', initials: 'ch' });
  });

  it('保留连续的非中文字母与数字块（全拼和首字母均不拆散）', () => {
    expect(titlePinyin('ABC123流浪地球XYZ')).toEqual({
      full: 'abc123liulangdiqiuxyz',
      initials: 'abc123lldqxyz',
    });
    expect(titlePinyin('EVA新世纪福音战士')).toEqual({
      full: 'evaxinshijifuyinzhanshi',
      initials: 'evaxsjfyzs',
    });
    expect(titlePinyin('The Matrix 1999')).toEqual({
      full: 'thematrix1999',
      initials: 'thematrix1999',
    });
  });

  it('支持 ü 韵母、繁体字与汉字零（〇）', () => {
    expect(titlePinyin('绿茶')).toEqual({ full: 'lücha', initials: 'lc' });
    expect(titlePinyin('女人')).toEqual({ full: 'nüren', initials: 'nr' });
    expect(titlePinyin('旅行')).toEqual({ full: 'lüxing', initials: 'lx' });
    expect(titlePinyin('萬萬沒想到')).toEqual({ full: 'wanwanmeixiangdao', initials: 'wwmxd' });
    expect(titlePinyin('臺灣風雲')).toEqual({ full: 'taiwanfengyun', initials: 'twfy' });
    expect(titlePinyin('二〇〇八')).toEqual({ full: 'erlinglingba', initials: 'ellb' });
  });

  it('正确处理常见影视片名多音词', () => {
    const cases: Array<[string, string, string]> = [
      ['重庆森林', 'chongqingsenlin', 'cqsl'],
      ['长城', 'changcheng', 'cc'],
      ['长安十二时辰', 'changanshiershichen', 'casesc'],
      ['成长的烦恼', 'chengzhangdefannao', 'czdfn'],
      ['重返未来', 'chongfanweilai', 'cfwl'],
      ['大长今', 'dachangjin', 'dcj'],
      ['音乐之声', 'yinyuezhisheng', 'yyzs'],
      ['快乐星球', 'kuailexingqiu', 'klxq'],
      ['银行大劫案', 'yinhangdajiean', 'yhdja'],
      ['传奇', 'chuanqi', 'cq'],
      ['水浒传', 'shuihuzhuan', 'shz'],
      ['甄嬛传', 'zhenhuanzhuan', 'zhz'],
      ['藏海传', 'zanghaizhuan', 'zhz'],
      ['朝阳', 'zhaoyang', 'zy'],
      ['主角', 'zhujue', 'zj'],
      ['倔强', 'juejiang', 'jj'],
    ];
    for (const [title, full, initials] of cases) {
      expect(titlePinyin(title), title).toEqual({ full, initials });
    }
  });

  it('空串和纯标点返回空结果', () => {
    expect(titlePinyin('')).toEqual({ full: '', initials: '' });
    expect(titlePinyin('  —— · ！ ')).toEqual({ full: '', initials: '' });
  });
});
