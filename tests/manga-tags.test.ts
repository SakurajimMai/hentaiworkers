import assert from 'node:assert/strict';
import test from 'node:test';
import {
  cleanMangaDisplayTitle,
  isPlaceholderMangaTitle,
  mangaChapterLabel,
  mangaRecordHasTag,
  mangaTagHref,
  normalizeMangaTagQuery,
  normalizeMangaTags,
  parseMangaTags,
} from '../lib/manga-tags';

test('仅过滤 WNACG 的历史章节预览，保留真实标签和其他来源', () => {
  const values = ['合集', '第1話 [社团] 标题', '第12話 最终话', '原創', '第1話'];
  assert.deepEqual(parseMangaTags(JSON.stringify(values), { sourceChatTitle: 'WNACG' }), ['合集', '原創', '第1話']);
  assert.deepEqual(normalizeMangaTags(values, { sourceChatTitle: 'Other' }), values);
});

test('来源名变化或只有来源键时仍能排除旧章节预览', () => {
  const tags = ['第 １２ 话&nbsp;完结篇', '第1話 [作者] 标题', '合集'];
  const source = { sourceChatTitle: '新名称', sourceChatId: ' wnacg ' };
  assert.deepEqual(normalizeMangaTags(tags, source), ['合集']);
  assert.deepEqual(normalizeMangaTags(tags, { sourceKey: 'wnacg:123:456' }), ['合集']);
  assert.equal(mangaRecordHasTag(JSON.stringify(tags), tags[1], source), false);
  assert.equal(mangaRecordHasTag(JSON.stringify(tags), tags[1]), true);
});

test('目录显示话数一次，保留完整标题并还原空格', () => {
  assert.equal(mangaChapterLabel(1, '第 1 话'), '第1話');
  assert.equal(mangaChapterLabel(2, null), '第2話');
  assert.equal(mangaChapterLabel(6, '[作者]&nbsp;&nbsp;标题'), '第6話 [作者] 标题');
  assert.equal(mangaChapterLabel(12, '第12話 完結編+AFTER'), '第12話 完結編+AFTER');
});

test('解析 JSON 漫画标签并去掉空白', () => {
  assert.deepEqual(parseMangaTags('["萝莉", " 纯爱 ", ""]'), ['萝莉', '纯爱']);
});

test('解析旧的逗号分隔漫画标签', () => {
  assert.deepEqual(parseMangaTags('校园，后宫、NTR'), ['校园', '后宫', 'NTR']);
});

test('漫画标签去重并限制数量', () => {
  const tags = normalizeMangaTags(['A', 'a', 'A', ' B ']);
  assert.deepEqual(tags, ['A', 'a', 'B']);
});

test('漫画标签精确匹配，不把子串当成标签', () => {
  const raw = JSON.stringify(['超级萝莉', '纯爱']);
  assert.equal(mangaRecordHasTag(raw, '超级萝莉'), true);
  assert.equal(mangaRecordHasTag(raw, '萝莉'), false);
  assert.equal(mangaRecordHasTag(raw, '里番标签名'), false);
});

test('漫画标签链接只指向漫画目录', () => {
  assert.equal(mangaTagHref('校园'), '/manga?tag=%E6%A0%A1%E5%9B%AD');
  assert.equal(mangaTagHref('  '), '/manga');
});

test('查询标签会做 NFKC 规范化', () => {
  assert.equal(normalizeMangaTagQuery('  Ａ '), 'A');
});

test('漫画标题去掉原作/角色模板尾巴与绅士漫画源推广链接尾巴，不误伤正常标题', () => {
  assert.equal(
    cleanMangaDisplayTitle('早乙女乱马 铃鹿御前 BBC 原作： Order'),
    '早乙女乱马 铃鹿御前 BBC',
  );
  assert.equal(cleanMangaDisplayTitle('kei SPH/BBC 原作: 角色:'), 'kei SPH/BBC');
  assert.equal(
    cleanMangaDisplayTitle(
      '家庭内NTR～僕以外、全員シてた～(2)「第二話なつこ(姉)」 除我以外的全家人都臣服于黑人留学生的大鸡巴（第二部）（姐篇） 绅士漫画源：https://www.wnacg.com/photos-index-aid-299908.html ♥️ 点击观看 ♠️',
    ),
    '家庭内NTR～僕以外、全員シてた～(2)「第二話なつこ(姉)」 除我以外的全家人都臣服于黑人留学生的大鸡巴（第二部）（姐篇）',
  );
  assert.equal(
    cleanMangaDisplayTitle(
      '某作品标题 ♥️ 点击观看 ♠️ 紳士漫畫源: https://www.wnacg.com/photos-index-aid-12345.html',
    ),
    '某作品标题',
  );
  assert.equal(
    cleanMangaDisplayTitle('作品名 | 圖源：http://example.com/gallery/1'),
    '作品名',
  );
  assert.equal(
    cleanMangaDisplayTitle(
      '绅士漫画源：https://www.wnacg.com/photos-index-aid-299908.html ♥️ 点击观看 ♠️',
    ),
    '',
  );

  // Normal titles must remain completely intact
  assert.equal(
    cleanMangaDisplayTitle('災害等級：神 高衩洗腦大叔(一拳超人)'),
    '災害等級：神 高衩洗腦大叔(一拳超人)',
  );
  assert.equal(cleanMangaDisplayTitle('來源：未知的少女'), '來源：未知的少女');
  assert.equal(cleanMangaDisplayTitle('图源与画集'), '图源与画集');
  assert.equal(cleanMangaDisplayTitle('不许点击观看'), '不许点击观看');
});

test('isPlaceholderMangaTitle 精准识别 wnacg:xxxx 等源键占位符标题', () => {
  assert.equal(isPlaceholderMangaTitle('wnacg:416937'), true);
  assert.equal(isPlaceholderMangaTitle('wnacg：416937'), true);
  assert.equal(isPlaceholderMangaTitle('  WNACG : 416940  '), true);
  assert.equal(isPlaceholderMangaTitle('wnacg:416937:340326'), true);
  assert.equal(isPlaceholderMangaTitle('jm:507253'), true);
  assert.equal(isPlaceholderMangaTitle('18comic:999'), true);
  assert.equal(isPlaceholderMangaTitle('nhentai:543210'), true);
  assert.equal(isPlaceholderMangaTitle('ehentai:abc_123-45'), true);
  assert.equal(isPlaceholderMangaTitle('tg:1001'), true);
  assert.equal(
    isPlaceholderMangaTitle('Custom_Source-99', 'custom_source-99'),
    true,
  );

  assert.equal(isPlaceholderMangaTitle('Custom_Source-99', 'other-key'), false);
  assert.equal(
    isPlaceholderMangaTitle('娘のすきぴに恋焦ガレ2', 'wnacg:412185'),
    false,
  );
  assert.equal(
    isPlaceholderMangaTitle('災害等級：神 高衩洗腦大叔(一拳超人)', 'wnacg:422597'),
    false,
  );
  assert.equal(isPlaceholderMangaTitle('', 'wnacg:416937'), false);
  assert.equal(isPlaceholderMangaTitle(null, 'wnacg:416937'), false);
});
