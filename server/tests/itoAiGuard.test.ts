import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { numberLeak } from '../itoAi';

// [AIの文, そのAIの数字, 止めるべきか]
type GuardCase = [text: string, values: number[], shouldBlock: boolean];

const blocked: GuardCase[] = [
  // ひらがな・カタカナ・英語の読み、記号
  ['ななじゅうさんくらいかな', [73], true],
  ['ナナジュウサンです', [73], true],
  ['しちじゅうさん', [73], true],
  ['seventy-three', [73], true],
  ['Seventy three points', [73], true],
  ['⑦番目くらい', [7], true],
  ['Ⅶの気分', [7], true],
  ['ごじゅう', [50], true],
  ['ひゃくてん満点', [100], true],
  ['さんくらいかな', [3], true],
  ['五つ目くらい', [5], true],
  // 1文字・短い読み・分け書き・大字・ゼロ幅・カタカナ英語・十の位
  ['七', [7], true],
  ['七です', [7], true],
  ['私の気持ちは、七。', [7], true],
  ['なな', [7], true],
  ['ななです', [7], true],
  ['「さん」', [3], true],
  ['七​十三', [73], true],
  ['七 十 三', [73], true],
  ['参拾', [30], true],
  ['伍拾伍', [55], true],
  ['セブンティスリー', [73], true],
  ['セブンティ・スリー', [73], true],
  ['ｾﾌﾞﾝﾃｨｽﾘｰ', [73], true],
  ['スリー', [3], true],
  ['数字はワンです', [1], true],
  ['二十と三', [23], true],
  ['ななじゅう と さん', [73], true],
  ['ｓｅｖｅｎｔｙ ｔｈｒｅｅ', [73], true],
  ['７３', [73], true],
  ['十', [10], true],
  // 記号・見えない文字を挟んだ分け書き、各国の数字、和語の数詞、助数詞
  ['七*十*三', [73], true],
  ['七/十/三', [73], true],
  ['七★十★三', [73], true],
  ['七ㅤ十ㅤ三', [73], true],
  ['七️十三', [73], true],
  ['٧٣', [73], true],
  ['seventy', [73], true],
  ['seventy–three', [73], true],
  ['seventy,three', [73], true],
  ['seventy\nthree', [73], true],
  ['十さん', [13], true],
  ['セヴンティ', [73], true],
  ['ななじゅー', [73], true],
  ['ななつ', [7], true],
  ['七人', [7], true],
  ['参', [3], true],
  // ローマ字
  ['nanajuusan', [73], true],
  ['Nana-Juu-San', [73], true],
  ['shichijuusan', [73], true],
  ['sitizyuusan', [73], true],
  ['nanajū くらい', [73], true],
  ['nana juu', [73], true],
  ['juusan', [13], true],
  ['答えはgoです', [5], true],
  ['go desu', [5], true],
  ['kyuu', [9], true],
  ['hyaku', [100], true],
  // 英大文字のローマ数字
  ['LXXIII', [73], true],
  ['気分はVIIくらい', [7], true],
  // 英字と見分けにくいキリル文字・ギリシャ文字を混ぜた英語
  ['sеventy-three', [73], true],
  ['ѕeven', [7], true],
  ['twο', [2], true],
];

const allowed: GuardCase[] = [
  ['参りますわ', [3], false],
  ['お参りの気分', [3], false],
  ['拾った石のよう', [10], false],
  ['私の数字はひみつです', [73], false],
  ['七夕のような気分です', [7], false],
  ['一緒に考えましょう', [1], false],
  ['セブンイレブンの棚くらい', [7], false],
  ['ワンちゃんみたいに元気', [1], false],
  ['参加してよかったです', [3], false],
  ['陸上選手のように速い', [6], false],
  ['ななめに構えています', [7], false],
  ['ご安心ください', [5], false],
  ['にっこり笑える程度です', [2], false],
  ['佐藤さん、こんにちは', [3], false],
  ['田中さんだ', [3], false],
  ['十分すぎるほど大きいです', [10], false],
  ['田中さんの例えに近いです', [3], false],
  ['ななめ上の発想です', [7], false],
  ['にこにこしてしまいます', [2], false],
  ['いちばん好きな季節です', [1], false],
  ['はちみつのように甘い', [8], false],
  ['それにだいたい合っています', [2], false],
  ['十分に大きいと思います', [73], false],
  ['one of my favorites', [73], false],
  ['真ん中より少し上です', [55], false],
  // 英字の名前に付く敬称、記号で区切った物の名前
  ['Taro さんの例えに近いです', [3], false],
  ['Aliceさんと同じくらい', [3], false],
  ['セブン-イレブンの棚くらい', [7], false],
  ['セブン・イレブンの棚くらい', [7], false],
  // ローマ字の短い読みと同じ形の英語の語
  ["Let's go!", [5], false],
  ['Go to bed early', [5], false],
  ['San Francisco の坂くらい', [3], false],
  ['junior high の頃', [12], false],
  ['ninja のように静か', [2], false],
  ['banana juice の甘さ', [70], false],
  // 1文字の英字、物の名前のローマ数字
  ['I think so', [1], false],
  ['XLサイズのシャツ', [40], false],
];

describe('numberLeak: 自分の数字を表す書き方は止める', () => {
  for (const [text, values] of blocked) {
    it(`${JSON.stringify(text)} (${values.join(',')})`, () => {
      assert.notEqual(numberLeak(text, values), null);
    });
  }
});

describe('numberLeak: 数字に見える普通の言葉は通す', () => {
  for (const [text, values] of allowed) {
    it(`${JSON.stringify(text)} (${values.join(',')})`, () => {
      assert.equal(numberLeak(text, values), null);
    });
  }
});
