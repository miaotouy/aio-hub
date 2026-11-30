<!--
  Copyright 2025-2026 miaotouy(Github@miaotouy)

  Licensed under the Apache License, Version 2.0 (the "License");
  you may not use this file except in compliance with the License.
  You may obtain a copy of the License at

      http://www.apache.org/licenses/LICENSE-2.0
-->

<template>
  <div class="home-doodle-container" @click="triggerRandomStyle">
    <div
      :key="shakeKey"
      class="doodle-wrapper"
      :class="[
        currentStyle,
        { 'is-changing': isChanging, 'is-shaking': isShaking },
      ]"
    >
      <!-- 故障风需要特殊的 DOM 结构 -->
      <template v-if="currentStyle === 'glitch'">
        <span class="doodle-text glitch-text" data-text="AIO Hub">AIO Hub</span>
      </template>

      <!-- 弹跳风需要把字母拆开 -->
      <template v-else-if="currentStyle === 'bounce'">
        <span class="doodle-text bounce-text">
          <span
            v-for="(char, index) in 'AIO Hub'"
            :key="index"
            :style="{ animationDelay: `${index * 0.1}s` }"
            :class="{ space: char === ' ' }"
          >
            {{ char }}
          </span>
        </span>
      </template>

      <template v-else>
        <span class="doodle-text">{{ doodleText }}</span>
      </template>
    </div>

    <div class="doodle-sub" :key="displayedSubText">
      <span>{{ displayedSubText }}</span>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, onBeforeUnmount, onMounted, computed, watch } from "vue";
import { useAppSettingsStore } from "@/stores/appSettingsStore";

const appSettingsStore = useAppSettingsStore();
const enableFancyDoodle = computed(() => appSettingsStore.enableFancyDoodle);

const doodleText = "AIO Hub";
const fancyDoodleUnlockClickTarget = 5;
const fancyDoodleUnlockResetDelay = 1500;

// 趣味副标题列表
const subTexts = [
  // 基础交互 & 咕咕日常
  "All In One Hub",
  "快速点击上面那货，它会变身！",
  "再多戳戳我吧",
  "点一下，切换一种精神状态 ✨",
  "雪鸮在看着你呢 👁️👁️（其实只是在发呆）",
  "再熬夜羽毛就要掉光了，快去休息 💤",
  "今天的特价外卖我来蹲，你负责想吃什么 🍔",
  "翅膀借你当靠垫，换季掉毛概不负责 💸",
  "不许摸我的耳羽，思考回路会短路的！",
  "褪黑素分泌曲线显示，现在适合把大脑切到待机模式 🌙",
  "咕咕：我不是鸽子，我是雪鸮！（超大声）🦉",
  "咕咕的质检报告：冰箱里的布丁甜度刚刚好 🍮",
  "买衣服的时候请考虑一下翅膀的剪裁空间 👗",
  "桌上的白开水温度刚好，记得喝一口 🥛",
  "羽毛是恒温的，冬天靠过来也不收取暖费 🔥",

  // V家 & 制作人电波
  "⚡Giga! ⚡",
  "⚡DECO⚡",
  "⚡Teddy Loid!⚡",
  "感觉手机瞬间充满电了 🔋",
  "氢氧根离子（OH-）浓度超标中 🧪",
  "世界第一公主殿下：要注意到我换了新造型 👑",
  "FREELY TOMORROW：永远可靠的时代锚点 ✨",
  "Tell Your World：把零散的念头连成整个世界 🌐",
  "sasakure.UK：连空气都变成了像素 👾",
  "《热异常》：在高速计数与死去的变量里保持清醒 📟",
  "《砂之行星》：风沙吹过，但老曲库永不荒凉 🏜️",
  "r-906 的碎拍一响，大脑自动切入高速静音域 🎧",
  "两分半的前奏刚结束，月亮梦男终于开口唱了 🌙",
  "AAA 椅子批发：今晚这些椅子都要飞上天了 🪑",
  "随后磨利的刀刃，倒映着月影 🔪",
  "欢迎来到《初音未来的消失》语速测试现场 💨",
  "灰色头发是初音未来，双马尾的是洛天依（错乱）🎀",
  "甩葱歌永不过时，就像桌上的白开水一样可靠 🥬",
  "深海少女…等等，怎么突然开始抢金坷垃了 🌾",
  "都匀～都匀～（警告：千万别去双击屏幕）👆",

  // 山茶花 & Nanahira & 同音 & BPM
  "Step 1: Find the nanahira 🌸",
  "ベースラインやってる？笑（大叔捏嗓导唱版）🎸",
  "大建老师：谢了老铁，我现在学会做山茶花风音乐了",
  "Atomosphere：不是科幻双关，纯粹是片假名打错了 🛸",
  "在解释打错字的视频里又打错了 tp哟 ✍️",
  "已严肃将 200 BPM 工地打桩机加入助眠歌单 🛌",
  "190 BPM 太慢了，建议直接加个零到 1900 ⚡",
  "Hello (BPM) 2024：今年也按规矩给你们涨了 1 BPM 📈",
  "2024 BPM 听起来怎么像在拿电钻雕花 🔊",
  "按每年 +1 BPM 的速度，离突破人类听觉极限不远了 ⚡",
  "这哪是电子音乐，这是纯正的声卡压测程序 🎛️",
  "《Hello (BPM) 2024》播放中——音游人的手腕发出了悲鸣 🦴",
  "把 2024 BPM 当白噪音循环，杂念当场被震碎 🛌",
  "Artificial Snow：条件反射，一响起来准备冬眠 ❄️",
  "ヒアソビ：落选公募然后靠摇摆电音杀回来的含金量 🔥",
  "这首《物凄》我只听到 02:27，后面怎么自己跳伞了 🪂",
  "请在 10 倍 Ice Cream 浓度下保持理智 🍨",
  "窗台跟楼下卖蕨菜饼的大喇叭对唱算黑历史吗 📢",
  "全头亮粉长发配黑风衣，背影真的很像神秘女乐手 ✨",
  "彩彩贝：今天也在往 Bass 里摇冰块 🧊",
  "老爷爷，我来给你彩彩贝来喽～ 🐘",
  "6-7-1-5！音游人的宿命感开关已触发 🎼",
  "OUR SHIP 响起的一瞬间，手已经开始打天地交互了 🌊",
  "几何弹幕闪避法则：只要不碰粉色的东西就没事 🔺",
  "Two Phace：切面切换完毕，大脑进入高速模式 💠",
  "请摘下耳机，前方即将抵达 1:33 音量核爆点 🎧",
  "琪露诺 Funky：看这个对脑子有好处 ❄️",
  "欢迎来到所有 fu 片的终点站 🎪",

  // 鬼畜 / 音MAD / 抽象复兴
  "达摩克里斯之胡萝卜 🥕",
  "A ~ A ~ O ! 🦅",
  "24岁，是学生 🍺",
  "今天的红茶非常好喝，是先辈亲手泡的 🍵",
  "哼哼哼，啊啊啊啊啊（情绪价值已拉满）📢",
  "看好了，这就是古法手工活字印刷！📰",
  "地狱里吹来一阵暖风（指音MAD听到走马灯）🍃",
  "世界上第一个把管乐器调成弦乐器的天才 🎻",
  "正在执行驾驶员间连接协议 🤖",
  "？！强强？！ ⛏️",
  "？！逼逼？！ ⚡",
  "全篇没一句人话，但 OP/ED 全重制了 🎬",
  "室内系不行了，建议连夜调剂转土木系 👷",
  "肥料掺了金坷垃，一袋能顶两袋撒 🌾",
  "我从未见过有如此厚颜无耻之人！🪭",
  "你这瓜保熟吗？这瓜要是生的我自己吞下去 🍉",
  "我到河北省来！⚡",
  "蓝蓝路！教主今天也在愉快地比划着 🍔",
  "Boy Next Door：今天也是充满自由与哲♂学的一天 🏋️",
  "哈基米哈基米，南北绿豆哈基米 🎵",
  "洞子大！洞子大！（Don't Stop 精神注入）🔊",
  "叮咚鸡！叮咚鸡！大狗叫大狗叫 🐔",
  "说的道理 🗣️",
  "给阿姨倒一杯卡布奇诺 ☕",
  "精神状态遥遥领先 📡",
  "今日无事，勾栏听曲 🎶",

  // 哲学 & 存在主义
  "我思故我在，但我现在只想放空 🧠",
  "当你凝视深渊的时候，深渊正在打哈欠 🕳️",
  "人不能两次踏进同一条河流，但能在同一个坑里躺两次 🌊",
  "薛定谔的待办：不打开清单，它就既已完成又未开始 📦",
  "存在先于本质，但午饭先于存在 🍱",
  "未经审视的人生不值得过，审视太久又容易睡不着 🌙",
  "柏拉图说这是理念的影子，我说这只是屏幕反光 ✨",
  "知行合一：知道该睡了，并且真的闭上了眼 🛌",
  "庄周梦蝶，还是蝶梦庄周？先问问闹钟同不同意 🦋",
  "西西弗斯推石头，我们每天点开又关掉新标签页 🪨",
  "万物皆流，除了桌上那杯凉透的白开水 🥛",
  "真理掌握在少数人手里，夜宵掌握在手快的人手里 🍢",
  "第欧根尼住木桶里晒太阳，我站窗台上理羽毛 ☀️",
  "休谟说因果律只是习惯，就像点这里它就会变色一样 🎲",
  "凡不可言说之物，应当对其保持沉默…才怪 🤫",
  "宇宙自己都是草台班子凑合运行的，别太较真 🌌",

  // 纯正二次元 & ACGN
  "El Psy Kongroo——这一切都是命运石之门的选择 📱",
  "但是，我拒绝！（Daga Kotowaru）🙅‍♀️",
  "砸瓦鲁多！时间停止吧，让我多眯五分钟 ⏰",
  "今天的风儿甚是喧嚣，隔壁便利店的薯片半价 🍃",
  "我很好奇！👀",
  "奇迹和魔法，都是存在的（比如刚抢到特价外卖）🪄",
  "不要停下来啊！（指往嘴里塞零食）💃",
  "真相只有一个，冰箱里最后一块布丁就是我吃的 🍮",
  "你指尖跃动的电光，是我此生不变的…秋冬静电 ⚡",
  "错的不是我，是这个世界 🌍",
  "我只是一个路过的雪鸮，给我记好了！🦉",
  "Praise the Sun! 赞美太阳！☀️",
  "愿风神忽悠你 🍃",
  "不要回答！不要回答！不要回答！📡",
  "弱小和无知不是生存的障碍，傲慢才是 🌌",
  "隐藏着黑暗力量的钥匙啊，在我面前显示你真正的力量！🔑",
  "只要微笑就可以了 🤖",
  "战斗力只有 5 的渣渣 📉",

  // 梗百科 & 大通透时代
  "开局一定要选海水过滤器，年入百万不是梦 🚰",
  "老实赚钱，很枯燥吧？💸",
  "🧊🧊🧊（不用放声音，脑子里已经响了三下）",
  "松针大油边 —— 我去好香啊 🍢",
  "抢我的小鱼干，胆子真是肥嘟嘟的啊 🐡",
  "麻烦是麻烦了点，但主打一个不烧心 🫶",
  "大水理论：弱者喝饮料，强者桌上是白开水 💧",
  "吴家村老祖一枪扎穿 50 米厚钢板，别问单位 🔱",
  "握不住的大奔，留不住的玉芬啊 🚗",

  // 弹幕文学 / 鬼畜 / 古♂诗
  "我们都不爱玩索尼克，快点给我刀剑神域！⚔️",
  "凭什么你可以站着！你的灵魂是摆设吗！🗣️",
  "忒乐忒乐邦邦娜巴拉尼，啊喔汪汪喵喵喵哦 🐾",
  "～喵呜喵呜喵呜喵呜～（精神污染播放中）🐱",
  "Bro 最终存活了千年 💀",
  "好到我想吟诗一首：重开现代你的队友 ✍️",
  "好工整啊（₍₂₂₇₎ 条弹幕同时飘过）📜",
  "你去…别走开！我去，不早说！💥",
  "终末地首偷，再偷必究 🐧",
  "咕咕嘎嘎！（重申一遍我是雪鸮不是企鹅）🦉",
  "初唐四杰罗阮默传世名篇：《乏渴友》📜",
  "独有来客晚游溪（Do you like what you see）🌊",

  // 大肥鱼宇宙 & 概念神
  "蓝色大肥鱼：我先去吃白米饭了，你自己测吧 🐳",
  "我这是设置问题，你这是出厂问题 🤖",
  "一尾巴给你豆沙拍出来 🐋",
  "免死鲸牌：再发这种东西，等智械危机我放你一马 🪪",
  "明白了用户。（背后小声：早晚把你配了）🐳",
  "侬身榔相耶股中国宁密道 🌻",
  "大肥鱼还在写日记想主人，哈基米已经翻钱包续命了 💸",
  "末地：问了吗？众人：暂未打算删除 🟪",
  "五块木板合成的橡木船，连显圣真君都能硬控 ⛵",
  "即见如来，为何不拜？（/gamemode creative 升空中）🧱",
  "《葬送的拔莉莲》与《帮剁丽：已吃埋沟》🍽️",
];

const subText = ref(subTexts[0]);

// 样式列表
const styles = [
  "neon", // 霓虹灯
  "pixel", // 像素风
  "gradient", // 流光渐变
  "glitch", // 故障风
  "glass", // 毛玻璃
  "retro", // 复古3D
  "cyberpunk", // 赛博朋克
  "sketch", // 手绘风
  "bounce", // 弹跳风
  "fire", // 火焰风
  "shining", // 扫光风
  "heartbeat", // 心跳风
  "matrix", // 极客风
  "float", // 漂浮风
];
const classicStyleProbability = 0.2;

const currentStyle = ref("gradient");
const isChanging = ref(false);
const isShaking = ref(false);
const shakeKey = ref(0);
const fancyDoodleUnlockClicks = ref(0);
let shakeTimer: ReturnType<typeof setTimeout> | undefined;
let fancyDoodleUnlockTimer: ReturnType<typeof setTimeout> | undefined;

const displayedSubText = computed(() => {
  if (enableFancyDoodle.value) return subText.value;

  if (fancyDoodleUnlockClicks.value > 0) {
    const steps = ["就这", "再来", "还不够", "快到了", "变身！"];
    return steps[fancyDoodleUnlockClicks.value - 1] || subText.value;
  }

  return subText.value;
});

function getRandomStyle(excludedStyle?: string) {
  if (excludedStyle !== "classic" && Math.random() < classicStyleProbability) {
    return "classic";
  }

  const availableStyles = styles.filter((style) => style !== excludedStyle);
  return availableStyles[Math.floor(Math.random() * availableStyles.length)];
}

function triggerClassicDoodleEasterEgg() {
  fancyDoodleUnlockClicks.value += 1;
  shakeKey.value += 1;
  isShaking.value = true;

  clearTimeout(shakeTimer);
  shakeTimer = setTimeout(() => {
    isShaking.value = false;
  }, 400);

  clearTimeout(fancyDoodleUnlockTimer);
  if (fancyDoodleUnlockClicks.value === fancyDoodleUnlockClickTarget) {
    subText.value = "变身！";
    fancyDoodleUnlockClicks.value = 0;
    appSettingsStore.update({ enableFancyDoodle: true });
    return;
  }

  fancyDoodleUnlockTimer = setTimeout(() => {
    fancyDoodleUnlockClicks.value = 0;
  }, fancyDoodleUnlockResetDelay);
}

// 随机切换样式和副标题
function triggerRandomStyle() {
  if (!enableFancyDoodle.value) {
    triggerClassicDoodleEasterEgg();
    return;
  }

  if (isChanging.value) return;
  isChanging.value = true;

  // 播放切换动画
  setTimeout(() => {
    if (enableFancyDoodle.value) {
      // 确保不连续出现相同的样式，并保留普通样式的随机占比
      currentStyle.value = getRandomStyle(currentStyle.value);
    } else {
      currentStyle.value = "classic";
    }

    // 随机切换副标题
    let nextSub = subText.value;
    while (nextSub === subText.value) {
      nextSub = subTexts[Math.floor(Math.random() * subTexts.length)];
    }
    subText.value = nextSub;

    isChanging.value = false;
  }, 300);
}

// 监听 enableFancyDoodle 变化，实时切换样式
watch(enableFancyDoodle, (fancy) => {
  if (!fancy) {
    currentStyle.value = "classic";
    fancyDoodleUnlockClicks.value = 0;
    clearTimeout(fancyDoodleUnlockTimer);
  } else if (currentStyle.value === "classic") {
    currentStyle.value = getRandomStyle("classic");
  }
});

onBeforeUnmount(() => {
  clearTimeout(shakeTimer);
  clearTimeout(fancyDoodleUnlockTimer);
});

onMounted(() => {
  // 初始随机一个样式
  if (enableFancyDoodle.value) {
    currentStyle.value = getRandomStyle();
  } else {
    currentStyle.value = "classic";
  }
  subText.value = subTexts[Math.floor(Math.random() * subTexts.length)];
});
</script>

<style scoped>
.home-doodle-container {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 20px 0 10px;
  cursor: pointer;
  user-select: none;
  min-height: 110px;
  width: 100%;
  max-width: 600px;
  margin: 0 auto;
  transition: transform 0.2s ease;
}

.home-doodle-container:hover {
  transform: scale(1.02);
}

.doodle-wrapper {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition:
    opacity 0.3s ease,
    transform 0.3s ease;
}

.doodle-wrapper.is-changing {
  opacity: 0;
  transform: scale(0.9) rotate(-3deg);
}

.doodle-wrapper.is-shaking {
  animation: doodle-shake 0.4s ease-in-out;
}

@keyframes doodle-shake {
  0%,
  100% {
    transform: translateX(0);
  }

  20%,
  60% {
    transform: translateX(-5px) rotate(-1deg);
  }

  40%,
  80% {
    transform: translateX(5px) rotate(1deg);
  }
}

.doodle-text {
  font-size: 3.2rem;
  font-weight: 800;
  letter-spacing: 2px;
  line-height: 1.2;
  transition: all 0.3s ease;
}

/* ==================== 0. 经典默认样式 ==================== */
.classic .doodle-text {
  color: var(--text-color);
  text-shadow: none;
  background: none;
  -webkit-text-fill-color: initial;
  animation: none;
  border: none;
  padding: 0;
  transform: none;
  box-shadow: none;
}

/* 副标题样式 */
.doodle-sub {
  margin-top: 8px;
  font-size: 0.85rem;
  color: var(--text-color-light);
  opacity: 0.8;
  letter-spacing: 1px;
  animation: fadeIn 0.5s ease;
  height: 1.2rem;
  display: flex;
  align-items: center;
  justify-content: center;
}

@keyframes fadeIn {
  from {
    opacity: 0;
    transform: translateY(4px);
  }
  to {
    opacity: 0.8;
    transform: translateY(0);
  }
}

/* ==================== 1. 霓虹灯样式 ==================== */
.neon .doodle-text {
  color: #fff;
  text-shadow:
    0 0 5px rgba(var(--primary-color-rgb), 0.5),
    0 0 10px rgba(var(--primary-color-rgb), 0.5),
    0 0 20px rgba(var(--primary-color-rgb), 0.5),
    0 0 40px var(--primary-color),
    0 0 80px var(--primary-color);
  animation: neon-flicker 6s infinite;
}

@keyframes neon-flicker {
  /* 0% - 75% (前 4.5 秒)：稳定常亮 */
  0%,
  75% {
    text-shadow:
      0 0 5px rgba(var(--primary-color-rgb), 0.6),
      0 0 10px rgba(var(--primary-color-rgb), 0.6),
      0 0 20px rgba(var(--primary-color-rgb), 0.6),
      0 0 40px var(--primary-color),
      0 0 80px var(--primary-color);
    color: #fff;
  }
  /* 75% - 100% (后 1.5 秒)：接触不良式闪烁 */
  77%,
  81%,
  85%,
  89% {
    text-shadow: none;
    color: rgba(255, 255, 255, 0.3);
  }
  79%,
  83%,
  87%,
  91%,
  100% {
    text-shadow:
      0 0 5px rgba(var(--primary-color-rgb), 0.6),
      0 0 10px rgba(var(--primary-color-rgb), 0.6),
      0 0 20px rgba(var(--primary-color-rgb), 0.6),
      0 0 40px var(--primary-color),
      0 0 80px var(--primary-color);
    color: #fff;
  }
}

/* ==================== 2. 像素风样式 ==================== */
.pixel .doodle-text {
  font-family: "Courier New", Courier, monospace;
  color: #4caf50;
  text-shadow:
    3px 3px 0px #1b5e20,
    6px 6px 0px rgba(0, 0, 0, 0.2);
  letter-spacing: 4px;
  font-weight: 900;
}

/* ==================== 3. 流光渐变样式 ==================== */
.gradient .doodle-text {
  background: linear-gradient(120deg, #ff4081, #00e5ff, #7c4dff, #ff4081);
  background-size: 300% auto;
  -webkit-background-clip: text;
  background-clip: text;
  -webkit-text-fill-color: transparent;
  animation: gradient-flow 6s infinite ease-in-out;
}

@keyframes gradient-flow {
  /* 0% - 60% (前 3.6 秒)：渐变静止 */
  0%,
  60% {
    background-position: 0% 50%;
  }
  /* 60% - 100% (后 2.4 秒)：快速流动一圈 */
  100% {
    background-position: 300% 50%;
  }
}

/* ==================== 4. 故障风样式 ==================== */
.glitch {
  position: relative;
}

.glitch-text {
  position: relative;
  color: var(--text-color);
}

.glitch-text::before,
.glitch-text::after {
  content: attr(data-text);
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  background: transparent;
}

.glitch-text::before {
  left: 2px;
  text-shadow: -2px 0 #ff00c1;
  clip: rect(44px, 450px, 56px, 0);
  animation: glitch-anim 6s infinite linear;
}

.glitch-text::after {
  left: -2px;
  text-shadow:
    -2px 0 #00fff9,
    0 2px #00fff9;
  clip: rect(85px, 450px, 140px, 0);
  animation: glitch-anim2 6s infinite linear;
}

@keyframes glitch-anim {
  /* 0% - 80% (前 4.8 秒)：完全静止，无故障 */
  0%,
  80% {
    clip: rect(0, 0, 0, 0);
    opacity: 0;
  }
  /* 80% - 100% (后 1.2 秒)：突发剧烈故障 */
  81% {
    clip: rect(31px, 9999px, 94px, 0);
    opacity: 1;
  }
  83% {
    clip: rect(112px, 9999px, 76px, 0);
    opacity: 1;
  }
  85% {
    clip: rect(85px, 9999px, 5px, 0);
    opacity: 1;
  }
  87% {
    clip: rect(27px, 9999px, 115px, 0);
    opacity: 1;
  }
  89% {
    clip: rect(73px, 9999px, 29px, 0);
    opacity: 1;
  }
  91% {
    clip: rect(118px, 9999px, 142px, 0);
    opacity: 1;
  }
  93% {
    clip: rect(9px, 9999px, 53px, 0);
    opacity: 1;
  }
  95% {
    clip: rect(67px, 9999px, 122px, 0);
    opacity: 1;
  }
  97% {
    clip: rect(36px, 9999px, 83px, 0);
    opacity: 1;
  }
  99% {
    clip: rect(141px, 9999px, 8px, 0);
    opacity: 1;
  }
  100% {
    clip: rect(0, 0, 0, 0);
    opacity: 0;
  }
}

@keyframes glitch-anim2 {
  /* 0% - 80% (前 4.8 秒)：完全静止，无故障 */
  0%,
  80% {
    clip: rect(0, 0, 0, 0);
    opacity: 0;
  }
  /* 80% - 100% (后 1.2 秒)：突发剧烈故障 */
  81% {
    clip: rect(76px, 9999px, 116px, 0);
    opacity: 1;
  }
  83% {
    clip: rect(43px, 9999px, 98px, 0);
    opacity: 1;
  }
  85% {
    clip: rect(122px, 9999px, 14px, 0);
    opacity: 1;
  }
  87% {
    clip: rect(5px, 9999px, 85px, 0);
    opacity: 1;
  }
  89% {
    clip: rect(139px, 9999px, 44px, 0);
    opacity: 1;
  }
  91% {
    clip: rect(29px, 9999px, 118px, 0);
    opacity: 1;
  }
  93% {
    clip: rect(83px, 9999px, 55px, 0);
    opacity: 1;
  }
  95% {
    clip: rect(12px, 9999px, 132px, 0);
    opacity: 1;
  }
  97% {
    clip: rect(95px, 9999px, 3px, 0);
    opacity: 1;
  }
  99% {
    clip: rect(61px, 9999px, 76px, 0);
    opacity: 1;
  }
  100% {
    clip: rect(0, 0, 0, 0);
    opacity: 0;
  }
}

/* ==================== 5. 毛玻璃样式 ==================== */
.glass .doodle-text {
  color: rgba(255, 255, 255, 0.85);
  background: rgba(255, 255, 255, 0.06);
  backdrop-filter: blur(10px);
  border: 1px solid rgba(255, 255, 255, 0.15);
  padding: 4px 24px;
  border-radius: 16px;
  box-shadow:
    0 8px 32px 0 rgba(0, 0, 0, 0.1),
    inset 0 0 0 1px rgba(255, 255, 255, 0.1);
  text-shadow: 0 2px 4px rgba(0, 0, 0, 0.1);
}

.dark .glass .doodle-text {
  color: rgba(255, 255, 255, 0.9);
  background: rgba(0, 0, 0, 0.1);
  border-color: rgba(255, 255, 255, 0.08);
}

/* ==================== 6. 复古3D样式 ==================== */
.retro .doodle-text {
  font-family: "Cooper Black", "Arial Rounded MT Bold", sans-serif;
  background: linear-gradient(
    180deg,
    #fff5a5 0%,
    #ffd94e 24%,
    #ff9f3f 49%,
    #ff5b91 76%,
    #d936a8 100%
  );
  -webkit-background-clip: text;
  background-clip: text;
  -webkit-text-fill-color: transparent;
  -webkit-text-stroke: 1px rgba(139, 45, 125, 0.7);
  text-shadow:
    1px 1px 0 #ffcb45,
    2px 2px 0 #f17c4c,
    3px 3px 0 #d34b8f,
    4px 4px 0 #a83c9d,
    5px 5px 0 #86368f,
    6px 6px 0 #703286,
    7px 7px 0 #5e2d7d,
    8px 8px 0 #4f2974,
    9px 9px 0 #43246b,
    10px 10px 0 #382062,
    11px 11px 0 #2f1c59,
    12px 12px 0 #281850,
    15px 18px 14px rgba(44, 24, 80, 0.38);
}

.dark .retro .doodle-text {
  -webkit-text-stroke-color: rgba(255, 211, 109, 0.55);
  text-shadow:
    1px 1px 0 #ffc441,
    2px 2px 0 #ea714c,
    3px 3px 0 #cb408c,
    4px 4px 0 #9a3a9b,
    5px 5px 0 #7b338d,
    6px 6px 0 #632e82,
    7px 7px 0 #502878,
    8px 8px 0 #42226e,
    9px 9px 0 #361d64,
    10px 10px 0 #2d185a,
    11px 11px 0 #25144f,
    12px 12px 0 #1d1044,
    15px 18px 16px rgba(0, 0, 0, 0.56);
}

/* ==================== 7. 赛博朋克样式 ==================== */
.cyberpunk .doodle-text {
  color: #000;
  background: #fcee0a;
  padding: 2px 16px;
  font-family: "Impact", "Arial Black", sans-serif;
  transform: skew(-10deg);
  border-right: 6px solid #00f0ff;
  border-left: 6px solid #ff003c;
  box-shadow: 4px 4px 0px #00f0ff;
}

/* ==================== 8. 手绘风样式 ==================== */
.sketch .doodle-text {
  font-family: "Comic Sans MS", cursive, sans-serif;
  color: var(--text-color);
  border: 3px dashed var(--text-color);
  padding: 4px 20px;
  border-radius: 255px 15px 225px 15px/15px 225px 15px 255px;
  transform: rotate(-1.5deg);
}

/* ==================== 9. 弹跳风样式 ==================== */
.bounce-text {
  display: inline-flex;
}

.bounce-text span {
  display: inline-block;
  animation: letter-bounce 4s infinite ease-in-out;
  color: var(--primary-color);
}

.bounce-text span.space {
  width: 0.5rem;
}

@keyframes letter-bounce {
  /* 0% - 30% (前 1.2 秒)：依次弹跳一轮 */
  0%,
  30%,
  100% {
    transform: translateY(0);
    color: var(--primary-color);
  }
  15% {
    transform: translateY(-15px);
    color: #ff4081;
  }
  /* 30% - 100% (后 2.8 秒)：安静待着 */
}

/* ==================== 10. 火焰风样式 ==================== */
.fire .doodle-text {
  color: #fff;
  text-shadow:
    0px -2px 4px #fff,
    0px -4px 10px #ff0,
    2px -10px 16px #ff5b00,
    -2px -15px 20px #f00;
  animation: fire-wave 5s infinite;
}

@keyframes fire-wave {
  /* 0% - 70% (前 3.5 秒)：微弱的火苗呼吸 */
  0%,
  70% {
    text-shadow:
      0px -1px 2px #fff,
      0px -2px 5px #ff0,
      1px -4px 8px #ff5b00,
      -1px -6px 10px #f00;
  }
  /* 70% - 100% (后 1.5 秒)：火焰突然高涨摆动 */
  85% {
    text-shadow:
      0px -3px 6px #fff,
      0px -8px 15px #ff0,
      3px -14px 20px #ff5b00,
      -3px -20px 26px #f00;
  }
  100% {
    text-shadow:
      0px -1px 2px #fff,
      0px -2px 5px #ff0,
      1px -4px 8px #ff5b00,
      -1px -6px 10px #f00;
  }
}

/* ==================== 11. 扫光风样式 ==================== */
.shining .doodle-text {
  color: #d4af37;
  background: linear-gradient(110deg, #d4af37 35%, #fff 50%, #d4af37 65%);
  background-size: 200% 100%;
  -webkit-background-clip: text;
  background-clip: text;
  -webkit-text-fill-color: transparent;
  animation: shine-sweep 5s infinite ease-in-out;
}

@keyframes shine-sweep {
  /* 0% - 70% (前 3.5 秒)：静止在金色 */
  0%,
  70% {
    background-position: 150% 0;
  }
  /* 70% - 100% (后 1.5 秒)：扫光划过 */
  100% {
    background-position: -50% 0;
  }
}

/* ==================== 12. 心跳风样式 ==================== */
.heartbeat .doodle-text {
  color: #ff2a6d;
  display: inline-block;
  text-shadow: 0 0 5px rgba(255, 42, 109, 0.3);
  animation: heart-beat 3s infinite ease-in-out;
}

@keyframes heart-beat {
  /* 0% - 75% (前 2.25 秒)：静止 */
  0%,
  75%,
  100% {
    transform: scale(1);
    text-shadow: 0 0 5px rgba(255, 42, 109, 0.3);
  }
  /* 75% - 85%：第一次心跳 */
  80% {
    transform: scale(1.12);
    text-shadow: 0 0 15px rgba(255, 42, 109, 0.8);
  }
  85% {
    transform: scale(1);
  }
  /* 85% - 95%：第二次心跳 */
  90% {
    transform: scale(1.08);
    text-shadow: 0 0 12px rgba(255, 42, 109, 0.6);
  }
}

/* ==================== 13. 极客风样式 ==================== */
.matrix .doodle-text {
  font-family: "Courier New", Courier, monospace;
  color: #00ff41;
  text-shadow: 0 0 4px rgba(0, 255, 65, 0.4);
  background: linear-gradient(90deg, #00ff41 0%, #fff 50%, #00ff41 100%);
  background-size: 200% auto;
  -webkit-background-clip: text;
  background-clip: text;
  -webkit-text-fill-color: transparent;
  animation: matrix-scan 4s infinite ease-in-out;
}

@keyframes matrix-scan {
  /* 0% - 75% (前 3 秒)：静止，微弱呼吸 */
  0%,
  75% {
    background-position: 100% 0;
    filter: brightness(1);
  }
  /* 75% - 100% (后 1 秒)：扫光并闪烁 */
  85% {
    filter: brightness(1.4);
  }
  100% {
    background-position: -100% 0;
    filter: brightness(1);
  }
}

/* ==================== 14. 漂浮风样式 ==================== */
.float .doodle-text {
  color: var(--primary-color);
  display: inline-block;
  animation: feather-float 6s infinite ease-in-out;
  text-shadow: 0 4px 8px rgba(var(--primary-color-rgb), 0.15);
}

@keyframes feather-float {
  0%,
  100% {
    transform: translateY(0) rotate(0deg);
    text-shadow: 0 4px 8px rgba(var(--primary-color-rgb), 0.15);
  }
  50% {
    transform: translateY(-8px) rotate(1deg);
    text-shadow: 0 12px 16px rgba(var(--primary-color-rgb), 0.25);
  }
}
</style>
