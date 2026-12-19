/**
 * I Ching Core Calculation Engine
 * - 64 Hexagrams & 8 Trigrams indexing
 * - Authentic 大衍之數十八變 (Yarrow Stalk Divination)
 * - 宜變之爻 (Heaven-Earth Number 55 Rule)
 * - 本卦 / 之卦 / 互卦 / 錯卦 / 綜卦 / 交卦
 * - 爻際關係 (正、中、中正、應、與、承、乘)
 * - 經傳關鍵字檢索 (AND / OR)
 * - 《焦氏易林》4,096 首精準查詢與全文檢索
 */
class IChingEngine {
  constructor(ichingData, yilinData) {
    this.trigrams = ichingData.trigrams;
    this.hexagrams = ichingData.hexagrams;
    this.yilin = yilinData;

    this.byId = new Map();
    this.byName = new Map();
    this.byBinary = new Map();

    for (const h of this.hexagrams) {
      this.byId.set(h.id, h);
      this.byName.set(h.name, h);
      this.byBinary.set(h.binary, h);
    }

    this.posLabels = ["初爻", "二爻", "三爻", "四爻", "五爻", "上爻"];
  }

  getHexById(id) {
    return this.byId.get(Number(id)) || null;
  }

  getHexByName(name) {
    return this.byName.get(name) || null;
  }

  getHexByBits(bits) {
    return this.byBinary.get(bits.join("")) || null;
  }

  getHexByTrigrams(upperName, lowerName) {
    const upper = this.trigrams[upperName];
    const lower = this.trigrams[lowerName];
    if (!upper || !lower) return null;
    return this.getHexByBits([...lower.bits, ...upper.bits]);
  }

  /**
   * Simulate 1 change (一變) of 大衍之數 with `stalks` stalks.
   * Split randomly into left (天) and right (地), take 1 from right (人),
   * count both by 4 (remainder 0 counts as 4), return remaining stalks and step detail.
   */
  simulateOneChange(stalks) {
    // Realistic human split avoiding 0 on either side (keep at least 4 on each side)
    const minSide = 4;
    const maxLeft = stalks - minSide;
    const left = Math.floor(Math.random() * (maxLeft - minSide + 1)) + minSide;
    const right = stalks - left;

    const rightAfterOne = right - 1;
    const remLeft = left % 4 === 0 ? 4 : left % 4;
    const remRight = rightAfterOne % 4 === 0 ? 4 : rightAfterOne % 4;
    const removed = 1 + remLeft + remRight;
    const remaining = stalks - removed;

    return {
      start: stalks,
      left,
      right,
      remLeft,
      remRight,
      removed,
      remaining,
    };
  }

  /**
   * Simulate 3 changes (三變) to produce 1 line (6, 7, 8, or 9).
   */
  simulateOneLine() {
    const c1 = this.simulateOneChange(49);
    const c2 = this.simulateOneChange(c1.remaining);
    const c3 = this.simulateOneChange(c2.remaining);
    const value = c3.remaining / 4; // 6, 7, 8, or 9
    return {
      value,
      changes: [c1, c2, c3],
    };
  }

  /**
   * Simulate all 18 changes (六爻) at once.
   */
  castFullHexagram() {
    const lineResults = [];
    for (let i = 0; i < 6; i++) {
      lineResults.push(this.simulateOneLine());
    }
    return lineResults;
  }

  /**
   * Compute 宜變之爻 using 天地之數 (55) rule:
   * diff = 55 - sum(6 line values) [range 1..19]
   * Count up 初(1)->上(6), then back down 上(7)->初(12), then up 初(13)->上(18), 上(19).
   */
  computeYiBian(lineValues) {
    const sum = lineValues.reduce((a, b) => a + b, 0);
    const diff = 55 - sum;
    // Sequence 1-indexed positions (1..6) for diff = 1..19
    const seq = [1, 2, 3, 4, 5, 6, 6, 5, 4, 3, 2, 1, 1, 2, 3, 4, 5, 6, 6];
    const position = seq[Math.max(0, Math.min(seq.length - 1, diff - 1))];
    const valueAtPos = lineValues[position - 1];
    const isMoving = valueAtPos === 6 || valueAtPos === 9;
    return {
      sum,
      diff,
      position, // 1..6
      valueAtPos,
      isMoving,
    };
  }

  /**
   * Build complete divination analysis object from 6 line values [初..上] (each 6,7,8,9).
   */
  analyze(lineValues) {
    // Base bits: 7 or 9 -> 1 (yang), 6 or 8 -> 0 (yin)
    const benBits = lineValues.map((v) => (v === 7 || v === 9 ? 1 : 0));
    // Changed bits: 9->0, 6->1, 7->1, 8->0
    const zhiBits = lineValues.map((v) => {
      if (v === 9) return 0;
      if (v === 6) return 1;
      return v === 7 ? 1 : 0;
    });

    const benGua = this.getHexByBits(benBits);
    const zhiGua = this.getHexByBits(zhiBits);

    // 互卦 (卦中卦): lines 2,3,4 as lower; lines 3,4,5 as upper (0-indexed: 1,2,3 + 2,3,4)
    const huBits = [benBits[1], benBits[2], benBits[3], benBits[2], benBits[3], benBits[4]];
    const huGua = this.getHexByBits(huBits);

    // 錯卦: flip all 6 bits
    const cuoBits = benBits.map((b) => (b === 1 ? 0 : 1));
    const cuoGua = this.getHexByBits(cuoBits);

    // 綜卦: reverse order (180° flip)
    const zongBits = [...benBits].reverse();
    const zongGua = this.getHexByBits(zongBits);

    // 交卦: swap lower (0..2) and upper (3..5) trigrams
    const jiaoBits = [...benBits.slice(3, 6), ...benBits.slice(0, 3)];
    const jiaoGua = this.getHexByBits(jiaoBits);

    // Moving lines
    const movingPositions = [];
    lineValues.forEach((v, idx) => {
      if (v === 6 || v === 9) movingPositions.push(idx + 1);
    });

    // 宜變之爻
    const yiBian = this.computeYiBian(lineValues);
    const yiBianLine = benGua.lines[yiBian.position - 1];

    // 焦氏易林
    const yilinKey = `${benGua.name}之${zhiGua.name}`;
    const yilinPoem = this.yilin[yilinKey] || "（查無此條目）";

    return {
      lineValues: [...lineValues],
      benGua,
      zhiGua,
      huGua,
      cuoGua,
      zongGua,
      jiaoGua,
      movingPositions,
      yiBian: {
        ...yiBian,
        label: yiBianLine.label,
        lineObj: yiBianLine,
      },
      yilinKey,
      yilinPoem,
    };
  }

  /**
   * Compute 爻際關係 for a given hexagram and 1-based line position (1..6).
   */
  getLineRelations(hex, pos) {
    const idx = pos - 1;
    const bit = hex.bits[idx]; // 1=陽, 0=陰
    const isOddPos = pos % 2 === 1;
    const zheng = (isOddPos && bit === 1) || (!isOddPos && bit === 0);
    const zhong = pos === 2 || pos === 5;
    const zhongZheng = zhong && zheng;

    // 應/與: 1<->4, 2<->5, 3<->6
    const partnerIdx = idx < 3 ? idx + 3 : idx - 3;
    const partnerPos = partnerIdx + 1;
    const partnerBit = hex.bits[partnerIdx];
    const hasYing = bit !== partnerBit;

    // 承 (to line above) & 乘 (to line below)
    let cheng = null;
    if (idx < 5) {
      const aboveBit = hex.bits[idx + 1];
      if (bit === 0 && aboveBit === 1) cheng = "柔承剛";
      else if (bit === 1 && aboveBit === 0) cheng = "剛承柔";
      else cheng = bit === 1 ? "剛比剛" : "柔比柔";
    }

    let chengBelow = null;
    if (idx > 0) {
      const belowBit = hex.bits[idx - 1];
      if (bit === 0 && belowBit === 1) chengBelow = "柔乘剛";
      else if (bit === 1 && belowBit === 0) chengBelow = "剛乘柔";
    }

    return {
      zheng,
      zhong,
      zhongZheng,
      partnerPos,
      hasYing,
      cheng,
      chengBelow,
    };
  }

  /**
   * Search across 64 hexagrams' classics text with AND / OR logic.
   */
  searchClassics(query, mode = "AND", scopes = ["guaci", "tuan", "daxiang", "xugua", "zagua", "yaoci", "xiaoxiang"]) {
    const terms = query
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    if (!terms.length) return [];

    const matchText = (text) => {
      if (!text) return false;
      if (mode === "AND") return terms.every((t) => text.includes(t));
      return terms.some((t) => text.includes(t));
    };

    const results = [];
    for (const h of this.hexagrams) {
      const hits = [];
      if (scopes.includes("guaci") && matchText(h.guaci)) hits.push({ label: "卦辭", text: h.guaci });
      if (scopes.includes("tuan") && matchText(h.tuan)) hits.push({ label: "彖傳", text: h.tuan });
      if (scopes.includes("daxiang") && matchText(h.daxiang)) hits.push({ label: "大象傳", text: h.daxiang });
      if (scopes.includes("xugua") && matchText(h.xugua)) hits.push({ label: "序卦傳", text: h.xugua });
      if (scopes.includes("zagua") && matchText(h.zagua)) hits.push({ label: "雜卦傳", text: h.zagua });
      for (const ln of h.lines) {
        if (scopes.includes("yaoci") && matchText(ln.text)) hits.push({ label: `${ln.label}爻辭`, text: ln.text });
        if (scopes.includes("xiaoxiang") && matchText(ln.xiaoxiang)) hits.push({ label: `${ln.label}小象`, text: ln.xiaoxiang });
      }
      if (h.specialYao) {
        if (scopes.includes("yaoci") && matchText(h.specialYao.text)) hits.push({ label: h.specialYao.label, text: h.specialYao.text });
        if (scopes.includes("xiaoxiang") && matchText(h.specialYao.xiaoxiang)) hits.push({ label: `${h.specialYao.label}小象`, text: h.specialYao.xiaoxiang });
      }
      if (hits.length) {
        results.push({ hex: h, hits });
      }
    }
    return results;
  }

  /**
   * Search across all 4,096 Jiaoshi Yilin poems.
   */
  searchYilin(query, limit = 80) {
    const terms = query
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    if (!terms.length) return [];

    const results = [];
    for (const [key, poem] of Object.entries(this.yilin)) {
      if (terms.every((t) => poem.includes(t) || key.includes(t))) {
        results.push({ key, poem });
        if (results.length >= limit) break;
      }
    }
    return results;
  }
}

window.IChingEngine = IChingEngine;
