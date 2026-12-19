/**
 * I Ching Divination Studio — UI & Dual-Track AI Controller
 */
(function () {
  "use strict";

  const STORAGE_KEYS = {
    API_KEY: "iching_studio_gemini_api_key",
    MODEL: "iching_studio_gemini_model",
    TPL_STAGE1: "iching_studio_tpl_stage1",
    TPL_STAGE2: "iching_studio_tpl_stage2",
    HISTORY: "iching_studio_history_v1",
    GAS_URL: "iching_studio_gas_url",
    GAS_SECRET: "iching_studio_gas_secret",
    KB_STORE_ID: "iching_studio_kb_store_id",
    KB_ENABLED: "iching_studio_kb_enabled",
  };

  let engine = null;
  let defaultPrompts = null;

  const state = {
    // Default initial hexagram: 水天需 (5) with 初九動 -> 水風井 (48)
    lineValues: [9, 7, 7, 8, 7, 8], // bottom (初) to top (上)
    analysis: null,
    activeDetailRole: "benGua",
    // Interactive 18-change yarrow state
    yarrow: {
      step: 0, // 0..18
      currentStalks: 49,
      lines: [], // completed values [6|7|8|9]
      logs: [],
    },
    // AI state
    stage1Markdown: "",
    stage1Source: "",
    reflectionHistory: [], // [{role: 'user'|'model', text: '...'}]
  };

  const $ = (id) => document.getElementById(id);

  function showToast(msg) {
    const el = $("toast");
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(el._timer);
    el._timer = setTimeout(() => el.classList.remove("show"), 2600);
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  /**
   * Lightweight, dependency-free Markdown -> HTML renderer
   */
  function renderMarkdown(md) {
    if (!md) return "";
    const lines = md.replace(/\r\n/g, "\n").split("\n");
    let html = "";
    let inUl = false;
    let inOl = false;
    let inTable = false;
    let tableHeaderDone = false;

    const closeLists = () => {
      if (inUl) { html += "</ul>"; inUl = false; }
      if (inOl) { html += "</ol>"; inOl = false; }
      if (inTable) { html += "</tbody></table>"; inTable = false; tableHeaderDone = false; }
    };

    const inline = (txt) => {
      let s = escapeHtml(txt);
      s = s.replace(/`([^`]+)`/g, "<code>$1</code>");
      s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
      s = s.replace(/\*([^*]+)\*/g, "<em>$1</em>");
      s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
      return s;
    };

    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i];
      const trimmed = raw.trim();

      if (!trimmed) {
        closeLists();
        continue;
      }

      // Table row
      if (trimmed.startsWith("|") && trimmed.endsWith("|")) {
        const cells = trimmed.slice(1, -1).split("|").map((c) => c.trim());
        if (cells.every((c) => /^[-:]+$/.test(c))) {
          continue;
        }
        if (!inTable) {
          closeLists();
          inTable = true;
          tableHeaderDone = false;
          html += "<table><thead><tr>" + cells.map((c) => `<th>${inline(c)}</th>`).join("") + "</tr></thead><tbody>";
          tableHeaderDone = true;
        } else {
          html += "<tr>" + cells.map((c) => `<td>${inline(c)}</td>`).join("") + "</tr>";
        }
        continue;
      } else if (inTable) {
        closeLists();
      }

      if (/^#{1,4}\s+/.test(trimmed)) {
        closeLists();
        const level = trimmed.match(/^(#+)/)[1].length;
        html += `<h${level}>${inline(trimmed.replace(/^#+\s+/, ""))}</h${level}>`;
        continue;
      }

      if (/^---+$/.test(trimmed)) {
        closeLists();
        html += "<hr />";
        continue;
      }

      if (trimmed.startsWith("> ")) {
        closeLists();
        html += `<blockquote>${inline(trimmed.slice(2))}</blockquote>`;
        continue;
      }

      if (/^[-*•]\s+/.test(trimmed)) {
        if (inOl) { html += "</ol>"; inOl = false; }
        if (!inUl) { html += "<ul>"; inUl = true; }
        html += `<li>${inline(trimmed.replace(/^[-*•]\s+/, ""))}</li>`;
        continue;
      }

      if (/^\d+\.\s+/.test(trimmed)) {
        if (inUl) { html += "</ul>"; inUl = false; }
        if (!inOl) { html += "<ol>"; inOl = true; }
        html += `<li>${inline(trimmed.replace(/^\d+\.\s+/, ""))}</li>`;
        continue;
      }

      closeLists();
      html += `<p>${inline(trimmed)}</p>`;
    }
    closeLists();
    return html;
  }

  /**
   * Build visual CSS hexagram bars (rendered top line 6 -> bottom line 1)
   */
  function renderHexDiagramHtml(bits, lineValues = null, yiBianPos = null, compact = false) {
    let html = `<div class="hex-diagram${compact ? " compact" : ""}">`;
    for (let i = 5; i >= 0; i--) {
      const bit = bits[i];
      const val = lineValues ? lineValues[i] : null;
      const isMoving = val === 6 || val === 9;
      const isYiBian = yiBianPos === i + 1;
      const marker = val === 9 ? "○" : val === 6 ? "×" : "";
      const rowClass = `hex-line-row${isMoving ? " is-moving" : ""}${isYiBian ? " is-yibian" : ""}`;
      const barHtml =
        bit === 1
          ? `<div class="hex-bar-yang"></div>`
          : `<div class="hex-bar-yin-part"></div><div class="hex-bar-yin-part"></div>`;

      html += `<div class="${rowClass}">
        <div class="hex-bar-wrap">${barHtml}</div>
        ${compact ? "" : `<span class="hex-marker">${marker}</span>`}
      </div>`;
    }
    html += "</div>";
    return html;
  }

  function getValueName(v) {
    if (v === 9) return "老陽 9（動）";
    if (v === 6) return "老陰 6（動）";
    if (v === 7) return "少陽 7（靜）";
    return "少陰 8（靜）";
  }

  function getTemplates() {
    return {
      stage1: localStorage.getItem(STORAGE_KEYS.TPL_STAGE1) || defaultPrompts.stage1Template,
      stage2: localStorage.getItem(STORAGE_KEYS.TPL_STAGE2) || defaultPrompts.stage2Template,
    };
  }

  function assembleStage1Prompt() {
    if (!state.analysis) return "";
    const a = state.analysis;
    const { stage1 } = getTemplates();
    const dateVal = $("input-date").value || new Date().toISOString().slice(0, 10);
    const questionVal = $("input-question").value.trim() || "（尚未填寫具體占問事項，請依卦象大局與實務通則解析）";

    const movingLabels = a.movingPositions.length
      ? a.movingPositions.map((p) => `${a.benGua.lines[p - 1].label}（${a.lineValues[p - 1] === 9 ? "老陽9" : "老陰6"}）`).join("、")
      : "無動爻（六爻皆靜）";

    const movingLinesText = a.movingPositions.length
      ? a.movingPositions
          .map((p) => {
            const ln = a.benGua.lines[p - 1];
            return `  - ${ln.label}：${ln.text}（小象：${ln.xiaoxiang}）`;
          })
          .join("\n")
      : "  - （本卦無動爻，以本卦卦辭與宜變之爻為主參考）";

    const yiBianStatus = a.yiBian.isMoving ? "落於動爻（最強勢主變數）" : "落於靜爻（變革契機未發動）";
    const yiBianSummary = `${a.yiBian.label}（55 - ${a.yiBian.sum} = ${a.yiBian.diff}，${yiBianStatus}）`;
    const yiBianText = `  - ${a.yiBian.lineObj.label}：${a.yiBian.lineObj.text}（小象：${a.yiBian.lineObj.xiaoxiang}）`;

    const vars = {
      "{{date}}": dateVal,
      "{{question}}": questionVal,
      "{{ben_gua}}": `${a.benGua.fullName}（第 ${a.benGua.id} 卦，${a.benGua.name}）`,
      "{{zhi_gua}}": `${a.zhiGua.fullName}（第 ${a.zhiGua.id} 卦，${a.zhiGua.name}）`,
      "{{moving_lines}}": movingLabels,
      "{{yi_bian}}": yiBianSummary,
      "{{hu_gua}}": `${a.huGua.fullName}（${a.huGua.name}）`,
      "{{cuo_gua}}": `${a.cuoGua.fullName}（${a.cuoGua.name}）`,
      "{{zong_gua}}": `${a.zongGua.fullName}（${a.zongGua.name}）`,
      "{{jiao_gua}}": `${a.jiaoGua.fullName}（${a.jiaoGua.name}）`,
      "{{ben_guaci}}": a.benGua.guaci,
      "{{ben_daxiang}}": a.benGua.daxiang,
      "{{ben_tuan}}": a.benGua.tuan,
      "{{moving_lines_text}}": movingLinesText,
      "{{yi_bian_text}}": yiBianText,
      "{{zhi_guaci_daxiang}}": `${a.zhiGua.guaci}｜大象：${a.zhiGua.daxiang}`,
      "{{yilin_key}}": a.yilinKey,
      "{{yilin_poem}}": a.yilinPoem,
    };

    let out = stage1;
    for (const [k, v] of Object.entries(vars)) {
      out = out.split(k).join(v);
    }
    return out;
  }

  /**
   * Core state update when lineValues change
   */
  function updateAnalysis(newLineValues) {
    state.lineValues = [...newLineValues];
    state.analysis = engine.analyze(state.lineValues);
    state.activeDetailRole = "benGua";

    const a = state.analysis;
    $("current-gua-badge").textContent = `${a.benGua.fullName} → ${a.zhiGua.fullName}`;

    // Sync manual controls
    $("sel-upper").value = a.benGua.upper;
    $("sel-lower").value = a.benGua.lower;
    $("sel-hex-order").value = String(a.benGua.id);
    renderManualLinesEditor();

    // Render Tab 3 (Reading Panorama)
    renderReadingPanorama();

    // Sync Stage 1 prompt preview
    $("stage1-assembled-preview").value = assembleStage1Prompt();
  }

  function renderReadingPanorama() {
    const a = state.analysis;
    if (!a) return;

    const movingDesc = a.movingPositions.length
      ? `動爻：${a.movingPositions.map((p) => a.benGua.lines[p - 1].label).join("、")}`
      : "靜卦（無動爻）";

    $("reading-headline").textContent = `本卦【${a.benGua.fullName}】之【${a.zhiGua.fullName}】`;
    $("reading-subline").textContent = `${movingDesc} ｜ 宜變之爻：${a.yiBian.label}（天地之數 55 - ${a.yiBian.sum} = ${a.yiBian.diff}，${a.yiBian.isMoving ? "落於動爻" : "落於靜爻"}）`;

    const roles = [
      { key: "benGua", label: "本卦（當下）", hex: a.benGua, showMoving: true },
      { key: "zhiGua", label: "之卦（變卦）", hex: a.zhiGua, showMoving: false },
      { key: "huGua", label: "互卦（卦中卦）", hex: a.huGua, showMoving: false },
      { key: "cuoGua", label: "錯卦（對反）", hex: a.cuoGua, showMoving: false },
      { key: "zongGua", label: "綜卦（倒置）", hex: a.zongGua, showMoving: false },
      { key: "jiaoGua", label: "交卦（上下易）", hex: a.jiaoGua, showMoving: false },
    ];

    const grid = $("hex-relations-grid");
    grid.innerHTML = roles
      .map(
        (r) => `
      <div class="rel-card${state.activeDetailRole === r.key ? " active" : ""}" data-role="${r.key}">
        <div class="rel-role">${r.label}</div>
        ${renderHexDiagramHtml(r.hex.bits, r.showMoving ? a.lineValues : null, r.showMoving ? a.yiBian.position : null, true)}
        <div class="rel-name">${r.hex.unicode} ${r.hex.fullName}</div>
        <div class="rel-sub">第 ${r.hex.id} 卦 ・ ${r.hex.upper}上${r.hex.lower}下</div>
      </div>`
      )
      .join("");

    grid.querySelectorAll(".rel-card").forEach((card) => {
      card.addEventListener("click", () => {
        state.activeDetailRole = card.dataset.role;
        renderReadingPanorama();
      });
    });

    // Yilin block
    $("yilin-reading-key").textContent = `${a.yilinKey}（${a.benGua.fullName} → ${a.zhiGua.fullName}）`;
    $("yilin-reading-poem").textContent = a.yilinPoem;
    if ($("yilin-reading-plain")) $("yilin-reading-plain").style.display = "none";
    if ($("moving-lines-plain")) $("moving-lines-plain").style.display = "none";

    // Detail classics for active role
    const activeRoleObj = roles.find((r) => r.key === state.activeDetailRole) || roles[0];
    const hex = activeRoleObj.hex;
    const isBen = state.activeDetailRole === "benGua";

    $("detail-hex-title").textContent = `${hex.unicode} 第 ${hex.id} 卦：${hex.fullName}（${hex.name}）`;
    $("detail-hex-role").textContent = `檢視中：${activeRoleObj.label}`;

    const vern = window.ICHING_VERNACULAR?.hex?.[hex.id] || null;
    const makePlain = (label, text) =>
      text ? `<div class="vernacular-box"><span class="vernacular-tag">${label}白話</span>${escapeHtml(text)}</div>` : "";

    $("detail-hex-classics").innerHTML = `
      <div class="source-note-bar"><strong>離線白話說明來源：</strong>經文原文取自您的《易經探微》PDF；「白話」以經文／《彖傳》／《象傳》義理為主，「現代實務提醒」為補充說明（完全免走 API）。</div>
      ${vern?.modernTip ? `<div class="modern-tip-box"><strong>【補充】現代實務提醒：</strong>${escapeHtml(vern.modernTip)}</div>` : ""}
      <div class="classic-block">
        <div class="classic-label">卦辭</div>
        <div class="classic-text">${escapeHtml(hex.guaci)}</div>
        ${makePlain("卦辭", vern?.guaciPlain)}
      </div>
      <div class="classic-block">
        <div class="classic-label">大象傳（象曰）</div>
        <div class="classic-text">${escapeHtml(hex.daxiang)}</div>
        ${makePlain("大象", vern?.daxiangPlain)}
      </div>
      <div class="classic-block">
        <div class="classic-label">彖傳（彖曰）</div>
        <div class="classic-text">${escapeHtml(hex.tuan)}</div>
        ${makePlain("彖傳", vern?.tuanPlain)}
      </div>
      <div class="classic-block">
        <div class="classic-label">序卦傳</div>
        <div class="classic-text">${escapeHtml(hex.xugua)}</div>
      </div>
      <div class="classic-block">
        <div class="classic-label">雜卦傳</div>
        <div class="classic-text">${escapeHtml(hex.zagua)}</div>
      </div>
    `;

    // Render 6 lines (top to bottom: 上 -> 初)
    let linesHtml = "";
    if (hex.specialYao) {
      linesHtml += `
        <div class="yao-item">
          <div class="yao-head">
            <span class="yao-title">${escapeHtml(hex.specialYao.label)}</span>
            <div class="yao-tags"><span class="badge badge-indigo">全變特例</span></div>
          </div>
          <div class="yao-text">${escapeHtml(hex.specialYao.text)}</div>
          <div class="yao-xiang">小象：${escapeHtml(hex.specialYao.xiaoxiang)}</div>
        </div>
      `;
    }

    for (let i = 5; i >= 0; i--) {
      const ln = hex.lines[i];
      const pos = i + 1;
      const val = isBen ? a.lineValues[i] : null;
      const isMoving = isBen && (val === 6 || val === 9);
      const isYiBian = isBen && a.yiBian.position === pos;
      const rel = engine.getLineRelations(hex, pos);

      const tags = [];
      if (isMoving) tags.push(`<span class="badge badge-cinnabar">動爻 (${val})</span>`);
      if (isYiBian) tags.push(`<span class="badge badge-amber">宜變之爻</span>`);
      if (rel.zhongZheng) tags.push(`<span class="badge badge-jade">中正</span>`);
      else {
        if (rel.zhong) tags.push(`<span class="badge badge-jade">得中</span>`);
        if (rel.zheng) tags.push(`<span class="badge badge-neutral">當位</span>`);
        else tags.push(`<span class="badge badge-neutral">不當位</span>`);
      }
      tags.push(`<span class="badge badge-neutral">${rel.hasYing ? `與${rel.partnerPos}爻相應` : `與${rel.partnerPos}爻敵應`}</span>`);
      if (rel.chengBelow) tags.push(`<span class="badge badge-neutral">${rel.chengBelow}</span>`);

      linesHtml += `
        <div class="yao-item${isMoving ? " is-moving" : ""}${isYiBian ? " is-yibian" : ""}">
          <div class="yao-head">
            <span class="yao-title">${escapeHtml(ln.label)}</span>
            <div class="yao-tags">
              ${tags.join("")}
              <button type="button" class="btn btn-sm btn-plain-line" data-pos="${pos}" style="padding:0.15rem 0.45rem;font-size:0.72rem;">AI延伸</button>
            </div>
          </div>
          <div class="yao-text">${escapeHtml(ln.text)}</div>
          <div class="yao-xiang">小象：${escapeHtml(ln.xiaoxiang)}</div>
          ${(window.ICHING_YAO_PLAIN?.[hex.id]?.[i]) ? `<div class="vernacular-box"><span class="vernacular-tag">白話</span>${escapeHtml(window.ICHING_YAO_PLAIN[hex.id][i])}</div>` : ""}
          <div class="inline-ai-result" id="yao-plain-${pos}" style="display:none;"></div>
        </div>
      `;
    }
    $("detail-hex-lines").innerHTML = linesHtml;
    $("detail-hex-lines").querySelectorAll(".btn-plain-line").forEach((btn) => {
      btn.addEventListener("click", () => {
        const pos = Number(btn.dataset.pos);
        const ln = hex.lines[pos - 1];
        const target = $(`yao-plain-${pos}`);
        const prompt = `請用淺顯易懂的臺灣繁體中文白話，解析《易經》「${hex.fullName}」的【${ln.label}】：\n爻辭：${ln.text}\n小象傳：${ln.xiaoxiang}\n\n請依序說明：1. 字面白話翻譯 2. 處境與心態提醒 3. 現代生活或職場上的具體建議（簡潔明快，約 150～220 字）。`;
        explainPlainWithAIOrCopy(prompt, target, `${hex.fullName} ${ln.label}`);
      });
    });
  }

  /* ================= TAB 1: YARROW STALK DIVINATION ================= */
  function renderYarrowUI() {
    const y = state.yarrow;
    const posNames = ["初爻", "二爻", "三爻", "四爻", "五爻", "上爻"];
    const slotsEl = $("yarrow-slots");

    slotsEl.innerHTML = posNames
      .map((name, idx) => {
        const done = idx < y.lines.length;
        const current = idx === y.lines.length && y.step < 18;
        const subStep = current ? `進行中：第 ${(y.step % 3) + 1} 變` : done ? getValueName(y.lines[idx]) : "待起";
        const valDisplay = done ? y.lines[idx] : current ? `${y.currentStalks} 策` : "—";
        return `
          <div class="yarrow-slot${done ? " done" : current ? " current" : ""}">
            <div class="slot-pos">${name}</div>
            <div class="slot-val">${valDisplay}</div>
            <div class="slot-sub">${subStep}</div>
          </div>
        `;
      })
      .join("");

    const stepBtn = $("btn-yarrow-step");
    if (y.step >= 18) {
      stepBtn.disabled = true;
      stepBtn.textContent = "十八變已完成";
      const a = state.analysis;
      const sumEl = $("yarrow-summary");
      sumEl.style.display = "block";
      sumEl.innerHTML = `
        <div class="classic-label">起卦完成：${a.benGua.fullName} → ${a.zhiGua.fullName}</div>
        <div class="classic-text">
          六爻筮數（由初至上）：${a.lineValues.join("、")}（總和 ${a.yiBian.sum}）<br/>
          天地之數推算宜變之爻：55 - ${a.yiBian.sum} = ${a.yiBian.diff} → <strong>${a.yiBian.label}</strong>（${a.yiBian.isMoving ? "落於動爻，為最強勢主變數" : "落於靜爻，變革契機未發動"}）<br/>
          《焦氏易林》${a.yilinKey}：${escapeHtml(a.yilinPoem)}
        </div>
        <div class="flex-row mt-1">
          <button class="btn btn-primary btn-sm" id="btn-yarrow-view-reading">查看完整卦象與經傳 →</button>
          <button class="btn btn-indigo btn-sm" id="btn-yarrow-go-ai">直接前往 AI 解卦 →</button>
        </div>
      `;
      $("btn-yarrow-view-reading").addEventListener("click", () => switchTab("tab-reading"));
      $("btn-yarrow-go-ai").addEventListener("click", () => switchTab("tab-ai"));
    } else {
      stepBtn.disabled = false;
      const lineIdx = Math.floor(y.step / 3);
      const changeNum = (y.step % 3) + 1;
      stepBtn.textContent = `進行第 ${y.step + 1} 變（${posNames[lineIdx]}・第 ${changeNum} 變）`;
      $("yarrow-summary").style.display = "none";
    }

    $("yarrow-log").textContent = y.logs.join("\n") || "尚未開始起卦。";
  }

  function doOneYarrowChange() {
    const y = state.yarrow;
    if (y.step >= 18) return;
    const lineIdx = Math.floor(y.step / 3);
    const changeNum = (y.step % 3) + 1;
    const res = engine.simulateOneChange(y.currentStalks);
    y.step++;
    y.currentStalks = res.remaining;

    const posNames = ["初爻", "二爻", "三爻", "四爻", "五爻", "上爻"];
    y.logs.push(
      `第 ${String(y.step).padStart(2, "0")} 變 [${posNames[lineIdx]}-變${changeNum}]：原 ${res.start} 策 → 分左 ${res.left} / 右 ${res.right}，掛一揲四餘 (${res.remLeft}+${res.remRight}+1=${res.removed})，存 ${res.remaining} 策`
    );

    if (changeNum === 3) {
      const val = res.remaining / 4;
      y.lines.push(val);
      y.logs.push(`  ★ ${posNames[lineIdx]} 確定為 ${val}（${getValueName(val)}）`);
      y.currentStalks = 49;
      if (y.lines.length === 6) {
        updateAnalysis(y.lines);
        showToast("十八變起卦完成！");
      }
    }
    renderYarrowUI();
  }

  function doInstantYarrow() {
    resetYarrow();
    for (let i = 0; i < 18; i++) {
      doOneYarrowChange();
    }
  }

  function resetYarrow() {
    state.yarrow = { step: 0, currentStalks: 49, lines: [], logs: [] };
    renderYarrowUI();
  }

  /* ================= TAB 2: MANUAL SETUP & SEARCH ================= */
  function initSelectors() {
    const trigramOrder = ["乾", "兌", "離", "震", "巽", "坎", "艮", "坤"];
    const trigramOpts = trigramOrder
      .map((name) => {
        const t = engine.trigrams[name];
        return `<option value="${name}">${t.symbol} ${name}（${t.nature}）</option>`;
      })
      .join("");
    $("sel-upper").innerHTML = trigramOpts;
    $("sel-lower").innerHTML = trigramOpts;

    const hexOpts = engine.hexagrams
      .map((h) => `<option value="${h.id}">${String(h.id).padStart(2, "0")}. ${h.unicode} ${h.fullName}（${h.name}）</option>`)
      .join("");
    $("sel-hex-order").innerHTML = hexOpts;
    $("yilin-sel-ben").innerHTML = engine.hexagrams
      .map((h) => `<option value="${h.name}">${String(h.id).padStart(2, "0")}. ${h.fullName}（${h.name}）</option>`)
      .join("");
    $("yilin-sel-zhi").innerHTML = $("yilin-sel-ben").innerHTML;
  }

  function renderManualLinesEditor() {
    const posNames = ["初爻", "二爻", "三爻", "四爻", "五爻", "上爻"];
    const choices = [
      { v: 7, label: "少陽 7", moving: false },
      { v: 8, label: "少陰 8", moving: false },
      { v: 9, label: "老陽 9 (動)", moving: true },
      { v: 6, label: "老陰 6 (動)", moving: true },
    ];
    let html = "";
    for (let i = 5; i >= 0; i--) {
      const cur = state.lineValues[i];
      html += `
        <div class="manual-line-row">
          <strong>${posNames[i]}</strong>
          <div class="line-radio-group">
            ${choices
              .map(
                (c) => `<button type="button" class="line-choice-btn${cur === c.v ? " active" : ""}${c.moving ? " moving" : ""}" data-idx="${i}" data-val="${c.v}">${c.label}</button>`
              )
              .join("")}
          </div>
        </div>
      `;
    }
    const container = $("manual-lines-editor");
    container.innerHTML = html;
    container.querySelectorAll(".line-choice-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = Number(btn.dataset.idx);
        const val = Number(btn.dataset.val);
        const next = [...state.lineValues];
        next[idx] = val;
        updateAnalysis(next);
      });
    });
  }

  function runClassicSearch() {
    const q = $("input-classic-search").value.trim();
    const mode = $("sel-search-mode").value;
    const scopes = Array.from(document.querySelectorAll(".scope-cb:checked")).map((c) => c.value);
    const out = $("classic-search-results");
    if (!q) {
      out.innerHTML = '<p class="muted">請輸入至少一個關鍵字。</p>';
      return;
    }
    const results = engine.searchClassics(q, mode, scopes);
    if (!results.length) {
      out.innerHTML = '<p class="muted">查無符合條件的經傳條文。</p>';
      return;
    }
    const terms = q.split(/\s+/).filter(Boolean);
    const highlight = (txt) => {
      let s = escapeHtml(txt);
      for (const t of terms) {
        const esc = t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        s = s.replace(new RegExp(esc, "g"), `<mark>${escapeHtml(t)}</mark>`);
      }
      return s;
    };

    out.innerHTML =
      `<p class="muted">共找到 <strong>${results.length}</strong> 卦符合：</p>` +
      results
        .map(
          (r) => `
        <div class="search-result-item">
          <div class="flex-row" style="justify-content:space-between;">
            <strong>${r.hex.unicode} 第 ${r.hex.id} 卦 ${r.hex.fullName}</strong>
            <button class="btn btn-sm" data-load-hex="${r.hex.id}">載入此卦</button>
          </div>
          ${r.hits.map((h) => `<div style="font-size:0.86rem;margin-top:0.25rem;"><span class="badge badge-neutral">${h.label}</span> ${highlight(h.text)}</div>`).join("")}
        </div>`
        )
        .join("");

    out.querySelectorAll("[data-load-hex]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const hex = engine.getHexById(btn.dataset.loadHex);
        if (hex) {
          updateAnalysis(hex.bits.map((b) => (b === 1 ? 7 : 8)));
          switchTab("tab-reading");
        }
      });
    });
  }

  /* ================= TAB 4: YILIN ================= */
  function updateYilinLookup() {
    const ben = $("yilin-sel-ben").value;
    const zhi = $("yilin-sel-zhi").value;
    const key = `${ben}之${zhi}`;
    $("yilin-lookup-key").textContent = key;
    $("yilin-lookup-poem").textContent = engine.yilin[key] || "（查無此條目）";
    if ($("yilin-lookup-plain")) $("yilin-lookup-plain").style.display = "none";
  }

  function runYilinSearch() {
    const q = $("input-yilin-search").value.trim();
    const out = $("yilin-search-results");
    if (!q) {
      out.innerHTML = '<p class="muted">請輸入詩文關鍵字。</p>';
      return;
    }
    const results = engine.searchYilin(q, 100);
    if (!results.length) {
      out.innerHTML = '<p class="muted">查無符合之易林占詩。</p>';
      return;
    }
    const terms = q.split(/\s+/).filter(Boolean);
    const highlight = (txt) => {
      let s = escapeHtml(txt);
      for (const t of terms) {
        const esc = t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        s = s.replace(new RegExp(esc, "g"), `<mark>${escapeHtml(t)}</mark>`);
      }
      return s;
    };
    out.innerHTML =
      `<p class="muted">顯示前 <strong>${results.length}</strong> 筆結果：</p>` +
      results
        .map(
          (r) => `
        <div class="search-result-item">
          <div style="font-weight:700;color:var(--cinnabar);font-size:0.88rem;">${highlight(r.key)}</div>
          <div class="classic-text" style="font-size:0.94rem;">${highlight(r.poem)}</div>
        </div>`
        )
        .join("");
  }

  /* ================= TAB 5: GEMINI API & REFLECTION V2.0 ================= */
  function getActiveKbStoreId() {
    const enabled = $("cb-use-kb") ? $("cb-use-kb").checked : false;
    const storeId = ($("input-kb-store-id")?.value || localStorage.getItem(STORAGE_KEYS.KB_STORE_ID) || "").trim();
    return enabled && storeId ? storeId : "";
  }

  function updateKbBadge() {
    const badge = $("kb-active-badge");
    if (!badge) return;
    const storeId = getActiveKbStoreId();
    if (storeId) {
      badge.className = "badge badge-indigo";
      badge.textContent = `已掛載專屬知識庫`;
    } else {
      badge.className = "badge badge-neutral";
      badge.textContent = "未掛載知識庫（通用模式）";
    }
  }

  async function callGeminiAPI(contents, systemInstruction = null, options = {}) {
    const apiKey = ($("input-api-key").value || localStorage.getItem(STORAGE_KEYS.API_KEY) || "").trim();
    if (!apiKey) {
      throw new Error("請先輸入並儲存您的 Gemini API Key，或使用「軌道 B」免費複製至 NotebookLM。");
    }
    const model = $("sel-gemini-model").value || "gemini-3.8-flash";
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

    const body = { contents };
    if (systemInstruction) {
      body.systemInstruction = { parts: [{ text: systemInstruction }] };
    }

    const storeId = options.useFileSearch ? getActiveKbStoreId() : "";
    if (storeId) {
      body.tools = [
        {
          fileSearch: {
            fileSearchStoreNames: [storeId],
          },
        },
      ];
    }

    const resp = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

    const data = await resp.json();
    if (!resp.ok) {
      throw new Error(data.error?.message || `API 請求失敗（HTTP ${resp.status}）`);
    }
    let text = data.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("") || "";
    if (!text) throw new Error("模型未回傳文字內容，請稍後再試。");

    // 若啟用 File Search 且有回傳引用來源（groundingChunks），自動附在報告尾端
    if (storeId) {
      const chunks = data.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
      const seen = new Set();
      const cites = [];
      for (const ch of chunks) {
        const ctx = ch.retrievedContext;
        if (!ctx) continue;
        const title = ctx.title || ctx.uri || "知識庫文件";
        const page = ctx.pageNumber ? `（第 ${ctx.pageNumber} 頁）` : "";
        const label = `${title}${page}`;
        if (!seen.has(label)) {
          seen.add(label);
          cites.push(`- ${label}`);
        }
      }
      if (cites.length) {
        text += `\n\n---\n### 📚 本次解卦引用之專屬知識庫來源\n${cites.join("\n")}`;
      }
    }
    return text;
  }

  /* ================= GEMINI FILE SEARCH KB MANAGER ================= */
  function requireApiKey() {
    const apiKey = ($("input-api-key").value || localStorage.getItem(STORAGE_KEYS.API_KEY) || "").trim();
    if (!apiKey) {
      showToast("請先在上方輸入您的 Gemini API Key");
      throw new Error("尚未輸入 Gemini API Key");
    }
    return apiKey;
  }

  async function kbCreateStore() {
    const status = $("kb-upload-status");
    try {
      const apiKey = requireApiKey();
      const nameInput = prompt("請輸入新知識庫顯示名稱：", "易經個人知識庫");
      if (!nameInput) return;
      status.textContent = "正在建立專屬 File Search Store...";
      const resp = await fetch(`https://generativelanguage.googleapis.com/v1beta/fileSearchStores?key=${encodeURIComponent(apiKey)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ displayName: nameInput.trim() }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error?.message || `建立失敗 (${resp.status})`);
      $("input-kb-store-id").value = data.name;
      localStorage.setItem(STORAGE_KEYS.KB_STORE_ID, data.name);
      localStorage.setItem(STORAGE_KEYS.KB_ENABLED, "1");
      $("cb-use-kb").checked = true;
      updateKbBadge();
      status.textContent = `已建立並儲存知識庫：${data.name}，現在可於下方批次上傳您的易經書稿！`;
      showToast("專屬知識庫建立成功");
      kbListDocuments();
    } catch (err) {
      status.textContent = `錯誤：${err.message}`;
    }
  }

  async function kbListStores() {
    const picker = $("kb-stores-picker");
    const status = $("kb-upload-status");
    try {
      const apiKey = requireApiKey();
      status.textContent = "正在讀取您帳號底下的知識庫列表...";
      const resp = await fetch(`https://generativelanguage.googleapis.com/v1beta/fileSearchStores?key=${encodeURIComponent(apiKey)}`);
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error?.message || `讀取失敗 (${resp.status})`);
      const stores = data.fileSearchStores || [];
      if (!stores.length) {
        picker.style.display = "none";
        status.textContent = "目前尚未建立任何知識庫，請按「建立新知識庫」。";
        return;
      }
      picker.style.display = "block";
      picker.innerHTML =
        `<div class="muted" style="font-size:0.78rem;margin-bottom:0.35rem;">點擊即可選用知識庫：</div>` +
        stores
          .map(
            (s) => `<button type="button" class="btn btn-sm kb-pick-btn" data-store="${escapeHtml(s.name)}" style="margin:0 0.35rem 0.35rem 0;">${escapeHtml(s.displayName || s.name)}（${s.activeDocumentsCount || 0} 份文件）</button>`
          )
          .join("");
      picker.querySelectorAll(".kb-pick-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          $("input-kb-store-id").value = btn.dataset.store;
          localStorage.setItem(STORAGE_KEYS.KB_STORE_ID, btn.dataset.store);
          updateKbBadge();
          showToast("已選用知識庫");
          kbListDocuments();
        });
      });
      status.textContent = `共找到 ${stores.length} 個知識庫。`;
    } catch (err) {
      status.textContent = `錯誤：${err.message}`;
    }
  }

  async function kbListDocuments() {
    const listEl = $("kb-docs-list");
    const storeId = ($("input-kb-store-id").value || localStorage.getItem(STORAGE_KEYS.KB_STORE_ID) || "").trim();
    if (!storeId) {
      listEl.innerHTML = '<p class="muted" style="font-size:0.8rem;">尚未指定知識庫。</p>';
      return;
    }
    try {
      const apiKey = requireApiKey();
      const resp = await fetch(`https://generativelanguage.googleapis.com/v1beta/${storeId}/documents?key=${encodeURIComponent(apiKey)}`);
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error?.message || `讀取文件清單失敗 (${resp.status})`);
      const docs = data.documents || [];
      if (!docs.length) {
        listEl.innerHTML = '<p class="muted" style="font-size:0.8rem;">此知識庫目前還沒有文件，請由上方選擇檔案上傳。</p>';
        return;
      }
      listEl.innerHTML =
        `<div class="muted" style="font-size:0.78rem;margin-bottom:0.3rem;">已收錄 <strong>${docs.length}</strong> 份書稿：</div>` +
        docs
          .map(
            (d) => `<div class="flex-row" style="justify-content:space-between;padding:0.3rem 0;border-bottom:1px solid var(--border);font-size:0.82rem;">
              <span>📄 ${escapeHtml(d.displayName || d.name)}</span>
              <button type="button" class="btn btn-sm kb-del-doc" data-doc="${escapeHtml(d.name)}" style="padding:0.15rem 0.45rem;font-size:0.72rem;">移除</button>
            </div>`
          )
          .join("");
      listEl.querySelectorAll(".kb-del-doc").forEach((btn) => {
        btn.addEventListener("click", async () => {
          if (!confirm("確定從知識庫移除此文件嗎？")) return;
          try {
            const k = requireApiKey();
            const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/${btn.dataset.doc}?force=true&key=${encodeURIComponent(k)}`, {
              method: "DELETE",
            });
            if (!r.ok) throw new Error(`刪除失敗 (${r.status})`);
            showToast("已從知識庫移除文件");
            kbListDocuments();
          } catch (e) {
            showToast(e.message);
          }
        });
      });
    } catch (err) {
      listEl.innerHTML = `<p class="muted" style="color:var(--cinnabar);font-size:0.8rem;">${escapeHtml(err.message)}</p>`;
    }
  }

  async function kbUploadFiles() {
    const input = $("input-kb-files");
    const status = $("kb-upload-status");
    const btn = $("btn-kb-upload");
    const files = Array.from(input.files || []);
    if (!files.length) {
      showToast("請先選擇要上傳的 PDF / DOCX / TXT / MD 檔案");
      return;
    }
    const storeId = ($("input-kb-store-id").value || localStorage.getItem(STORAGE_KEYS.KB_STORE_ID) || "").trim();
    if (!storeId) {
      showToast("請先點「建立新知識庫」或填入既有 Store ID");
      return;
    }

    let apiKey;
    try {
      apiKey = requireApiKey();
    } catch {
      return;
    }

    btn.disabled = true;
    let okCount = 0;
    try {
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        status.textContent = `[${i + 1}/${files.length}] 正在上傳：${file.name}...`;

        const boundary = "iching_kb_" + Date.now() + "_" + Math.random().toString(36).slice(2);
        const metaPart = `--${boundary}
Content-Type: application/json; charset=UTF-8

${JSON.stringify({ displayName: file.name })}
`;
        const mimeType = file.type || (file.name.endsWith(".md") ? "text/markdown" : file.name.endsWith(".txt") ? "text/plain" : "application/octet-stream");
        const fileHeader = `--${boundary}
Content-Type: ${mimeType}

`;
        const closing = `
--${boundary}--`;
        const bodyBlob = new Blob([metaPart, fileHeader, file, closing], {
          type: `multipart/related; boundary=${boundary}`,
        });

        const uploadUrl = `https://generativelanguage.googleapis.com/upload/v1beta/${storeId}:uploadToFileSearchStore?uploadType=multipart&key=${encodeURIComponent(apiKey)}`;
        const upResp = await fetch(uploadUrl, {
          method: "POST",
          headers: { "Content-Type": `multipart/related; boundary=${boundary}` },
          body: bodyBlob,
        });
        const opData = await upResp.json();
        if (!upResp.ok) {
          throw new Error(`${file.name} 上傳失敗：${opData.error?.message || upResp.status}`);
        }

        // 等待雲端完成分塊與索引
        let op = opData;
        let polls = 0;
        while (op && op.name && !op.done && polls < 45) {
          status.textContent = `[${i + 1}/${files.length}] 正在雲端建立向量索引：${file.name}...`;
          await new Promise((r) => setTimeout(r, 2000));
          const pollResp = await fetch(`https://generativelanguage.googleapis.com/v1beta/${op.name}?key=${encodeURIComponent(apiKey)}`);
          op = await pollResp.json();
          polls++;
        }
        if (op && op.error) {
          throw new Error(`${file.name} 索引失敗：${op.error.message || JSON.stringify(op.error)}`);
        }
        okCount++;
      }
      status.textContent = `全部完成！已成功上傳並索引 ${okCount} 份書稿至您的專屬知識庫。`;
      showToast(`已成功上傳 ${okCount} 份書稿至知識庫`);
      input.value = "";
      kbListDocuments();
    } catch (err) {
      status.textContent = `上傳中斷：${err.message}`;
      showToast(err.message);
    } finally {
      btn.disabled = false;
    }
  }

  async function runStage1AI() {
    const btn = $("btn-run-stage1");
    const status = $("stage1-status");
    const prompt = assembleStage1Prompt();
    $("stage1-assembled-preview").value = prompt;

    btn.disabled = true;
    const activeStore = getActiveKbStoreId();
    status.textContent = activeStore
      ? "正在檢索您的專屬知識庫並由 Gemini 深度解卦，請稍候..."
      : "正在連線 Gemini 進行解卦，請稍候...";
    try {
      const md = await callGeminiAPI([{ role: "user", parts: [{ text: prompt }] }], null, { useFileSearch: true });
      state.stage1Markdown = md;
      state.stage1Source = activeStore
        ? "軌道 A：站內 Gemini API（已掛載專屬知識庫）"
        : "軌道 A：站內 Gemini API（簡單解釋）";
      updateSourceBadge();
      $("stage1-rendered").innerHTML = renderMarkdown(md);
      $("stage1-raw-editor").value = md;
      status.textContent = "解卦完成！您可檢視下方報告，或直接啟動第二階段反思引擎 V2.0。";
      showToast("AI 第一階段解卦完成");
    } catch (err) {
      status.textContent = `錯誤：${err.message}`;
      showToast(err.message);
    } finally {
      btn.disabled = false;
    }
  }

  function renderReflectionThread() {
    const container = $("reflection-thread");
    if (!state.reflectionHistory.length) {
      container.innerHTML = '<p class="muted">請點選上方模式（如 B 標準反思、E 挑戰解卦、F 對話探索）啟動第二階段反思。</p>';
      return;
    }
    container.innerHTML = state.reflectionHistory
      .map(
        (m) => `
      <div class="chat-msg ${m.role === "user" ? "user" : "assistant"}">
        <div class="muted" style="font-size:0.76rem;font-weight:700;margin-bottom:0.35rem;">
          ${m.role === "user" ? "提問與反思指令" : "易經解卦反思引擎 V2.0"}
        </div>
        <div class="ai-output" style="border:none;padding:0;min-height:0;background:transparent;">
          ${m.role === "user" ? escapeHtml(m.display || m.text).replace(/\n/g, "<br/>") : renderMarkdown(m.text)}
        </div>
      </div>`
      )
      .join("");
  }

  async function runReflectionTurn(userInstruction, displayLabel = null) {
    const originalReading = (state.stage1Markdown || $("stage1-raw-editor").value || "").trim();
    if (!originalReading) {
      showToast("請先執行第一階段 AI 解卦，或於「手動貼上原解」貼入解卦內容。");
      return;
    }

    const status = $("stage2-status");
    status.textContent = "反思引擎分析中，請稍候...";

    const { stage2 } = getTemplates();
    const isFirstTurn = state.reflectionHistory.length === 0;
    const contextHeader = isFirstTurn
      ? `【本次占卦資料】\n${assembleStage1Prompt().split("--------------------------------------------------")[0]}\n\n【待反思之原解報告】\n${originalReading}\n\n【使用者反思指令】\n${userInstruction}`
      : userInstruction;

    state.reflectionHistory.push({
      role: "user",
      text: contextHeader,
      display: displayLabel || userInstruction,
    });
    renderReflectionThread();

    try {
      const contents = state.reflectionHistory.map((m) => ({
        role: m.role === "user" ? "user" : "model",
        parts: [{ text: m.text }],
      }));
      const reply = await callGeminiAPI(contents, stage2);
      state.reflectionHistory.push({ role: "model", text: reply });
      renderReflectionThread();
      status.textContent = "反思完成，可於下方輸入追問繼續對話。";
    } catch (err) {
      state.reflectionHistory.pop();
      renderReflectionThread();
      status.textContent = `錯誤：${err.message}`;
      showToast(err.message);
    }
  }

  function updateSourceBadge() {
    const badge = $("stage1-source-badge");
    if (!badge) return;
    if (!state.stage1Markdown) {
      badge.className = "badge badge-neutral";
      badge.textContent = "尚無原解";
    } else if (state.stage1Source.includes("軌道 B")) {
      badge.className = "badge badge-cinnabar";
      badge.textContent = state.stage1Source;
    } else {
      badge.className = "badge badge-jade";
      badge.textContent = state.stage1Source || "已載入原解";
    }
  }

  /**
   * Build structured Markdown report.
   * mode:
   *   - "standard": clean standard Markdown
   *   - "notion_copy": clean H2/H3 Markdown ready to paste into Notion & convert headings into Toggle headings
   *   - "notion_toggle": wraps major sections in <details><summary>...</summary>...</details> for auto-toggle on Notion Markdown import
   */
  function buildReportMarkdown(mode = "standard") {
    const a = state.analysis;
    const dateVal = $("input-date").value || new Date().toISOString().slice(0, 10);
    const questionVal = $("input-question").value.trim() || "未填寫";
    const moving = a.movingPositions.length
      ? a.movingPositions.map((p) => `${a.benGua.lines[p - 1].label}（${a.lineValues[p - 1]}）`).join("、")
      : "無動爻（靜卦）";
    const benVern = window.ICHING_VERNACULAR?.hex?.[a.benGua.id];
    const zhiVern = window.ICHING_VERNACULAR?.hex?.[a.zhiGua.id];
    const yaoPlainArr = window.ICHING_YAO_PLAIN?.[a.benGua.id] || [];
    const srcLabel = state.stage1Source || "未指定（僅卦象與經傳紀錄）";

    const section = (title, body, openByDefault = false) => {
      if (mode === "notion_toggle") {
        return `<details${openByDefault ? " open" : ""}>
<summary><strong>${title}</strong></summary>

${body.trim()}

</details>

`;
      }
      return `## ${title}

${body.trim()}

`;
    };

    let md = `# 易經占卦紀錄｜${a.benGua.fullName} → ${a.zhiGua.fullName}（${dateVal}）

`;
    md += `- **占問日期**：${dateVal}
`;
    md += `- **占問事項與背景**：${questionVal}
`;
    md += `- **本卦**：${a.benGua.fullName}（第 ${a.benGua.id} 卦，${a.benGua.upper}上${a.benGua.lower}下）
`;
    md += `- **之卦（變卦）**：${a.zhiGua.fullName}（第 ${a.zhiGua.id} 卦）
`;
    md += `- **動爻**：${moving}
`;
    md += `- **宜變之爻**：${a.yiBian.label}（55 - ${a.yiBian.sum} = ${a.yiBian.diff}，${a.yiBian.isMoving ? "落於動爻" : "落於靜爻"}）
`;
    md += `- **互卦 / 錯卦 / 綜卦 / 交卦**：${a.huGua.fullName} / ${a.cuoGua.fullName} / ${a.zongGua.fullName} / ${a.jiaoGua.fullName}
`;
    md += `- **解卦來源**：${srcLabel}

`;

    if (mode === "notion_copy") {
      md += `> Notion 排版小技巧：貼上後，點下方各個主標題左側的 \`⋮⋮\` → **Turn into → Toggle heading**，即可依需要自由折收各段內容。

`;
    }

    // 1. 經傳原文與離線白話
    let classicsBody = `### 本卦：${a.benGua.fullName}
`;
    classicsBody += `- **卦辭**：${a.benGua.guaci}
`;
    if (benVern?.guaciPlain) classicsBody += `  - 白話：${benVern.guaciPlain}
`;
    classicsBody += `- **大象傳**：${a.benGua.daxiang}
`;
    if (benVern?.daxiangPlain) classicsBody += `  - 白話：${benVern.daxiangPlain}
`;
    classicsBody += `- **彖傳**：${a.benGua.tuan}
`;
    if (benVern?.tuanPlain) classicsBody += `  - 白話：${benVern.tuanPlain}
`;
    if (benVern?.modernTip) classicsBody += `- **【補充】現代實務提醒**：${benVern.modernTip}
`;

    const focusPositions = a.movingPositions.length ? a.movingPositions : [a.yiBian.position];
    classicsBody += `
### 關鍵爻（動爻／宜變之爻）
`;
    for (const p of focusPositions) {
      const ln = a.benGua.lines[p - 1];
      classicsBody += `- **${ln.label}**：${ln.text}（小象：${ln.xiaoxiang}）
`;
      if (yaoPlainArr[p - 1]) classicsBody += `  - 白話：${yaoPlainArr[p - 1]}
`;
    }

    classicsBody += `
### 之卦：${a.zhiGua.fullName}
`;
    classicsBody += `- **卦辭**：${a.zhiGua.guaci}
`;
    if (zhiVern?.guaciPlain) classicsBody += `  - 白話：${zhiVern.guaciPlain}
`;
    classicsBody += `- **大象傳**：${a.zhiGua.daxiang}
`;
    if (zhiVern?.daxiangPlain) classicsBody += `  - 白話：${zhiVern.daxiangPlain}
`;

    md += section("卦象經傳與白話說明", classicsBody, false);

    // 2. 焦氏易林
    md += section(`《焦氏易林》：${a.yilinKey}`, `> ${a.yilinPoem}`, false);

    // 3. 第一階段解卦報告
    if (state.stage1Markdown) {
      let s1Body = state.stage1Markdown.trim();
      // In notion_copy mode, demote any top-level # to ##/### cleanly if needed
      if (mode === "notion_toggle") {
        md += section(`第一階段深度解卦報告（${srcLabel}）`, s1Body, true);
      } else {
        md += section(`第一階段深度解卦報告（${srcLabel}）`, s1Body, true);
      }
    }

    // 4. 第二階段反思紀錄
    if (state.reflectionHistory.length) {
      let refBody = "";
      for (const m of state.reflectionHistory) {
        const roleTitle = m.role === "user" ? "反思提問" : "反思引擎 V2.0 回應";
        refBody += `### ${roleTitle}

${m.role === "user" ? (m.display || m.text) : m.text}

`;
      }
      md += section("第二階段：易經解卦反思引擎 V2.0 紀錄", refBody, false);
    }

    return md;
  }

  function exportFullMarkdown(mode = "standard") {
    const a = state.analysis;
    const dateVal = $("input-date").value || new Date().toISOString().slice(0, 10);
    const md = buildReportMarkdown(mode);
    const suffix = mode === "notion_toggle" ? "_NotionToggle" : "";
    const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `易經占卦_${dateVal}_${a.benGua.name}之${a.zhiGua.name}${suffix}.md`;
    link.click();
    URL.revokeObjectURL(url);
    showToast(mode === "notion_toggle" ? "已下載 Notion Toggle 專用檔（匯入 Markdown 即可折疊）" : "已匯出完整 Markdown 報告");
  }

  function extractSummaryForNotion() {
    const manual = ($("input-notion-summary")?.value || "").trim();
    if (manual) return manual;
    const md = (state.stage1Markdown || "").trim();
    if (md) {
      // 優先擷取「六、綜合結論」區塊的前 280 字
      const m = md.match(/###\s*六[、.．][^\n]*\n([\s\S]{20,600}?)(?:\n###|\n---|$)/);
      const raw = (m ? m[1] : md).replace(/[#>*`]/g, "").replace(/\s+/g, " ").trim();
      return raw.slice(0, 280) + (raw.length > 280 ? "..." : "");
    }
    const a = state.analysis;
    const benVern = window.ICHING_VERNACULAR?.hex?.[a.benGua.id];
    return benVern?.modernTip || `${a.benGua.fullName}變${a.zhiGua.fullName}（宜變：${a.yiBian.label}）`;
  }

  function buildClassicsOnlyMarkdown() {
    const a = state.analysis;
    const benVern = window.ICHING_VERNACULAR?.hex?.[a.benGua.id];
    const zhiVern = window.ICHING_VERNACULAR?.hex?.[a.zhiGua.id];
    const yaoPlainArr = window.ICHING_YAO_PLAIN?.[a.benGua.id] || [];
    let body = `### 本卦：${a.benGua.fullName}\n`;
    body += `- 卦辭：${a.benGua.guaci}\n`;
    if (benVern?.guaciPlain) body += `- 卦辭白話：${benVern.guaciPlain}\n`;
    body += `- 大象傳：${a.benGua.daxiang}\n`;
    if (benVern?.daxiangPlain) body += `- 大象白話：${benVern.daxiangPlain}\n`;
    body += `- 彖傳：${a.benGua.tuan}\n`;
    if (benVern?.tuanPlain) body += `- 彖傳白話：${benVern.tuanPlain}\n`;
    if (benVern?.modernTip) body += `- 【補充】現代實務提醒：${benVern.modernTip}\n`;

    const focusPositions = a.movingPositions.length ? a.movingPositions : [a.yiBian.position];
    body += `\n### 關鍵爻（動爻／宜變之爻）\n`;
    for (const p of focusPositions) {
      const ln = a.benGua.lines[p - 1];
      body += `- ${ln.label}：${ln.text}（小象：${ln.xiaoxiang}）\n`;
      if (yaoPlainArr[p - 1]) body += `- 白話：${yaoPlainArr[p - 1]}\n`;
    }
    body += `\n### 之卦：${a.zhiGua.fullName}\n`;
    body += `- 卦辭：${a.zhiGua.guaci}\n`;
    if (zhiVern?.guaciPlain) body += `- 卦辭白話：${zhiVern.guaciPlain}\n`;
    body += `- 大象傳：${a.zhiGua.daxiang}\n`;
    if (zhiVern?.daxiangPlain) body += `- 大象白話：${zhiVern.daxiangPlain}\n`;
    return body;
  }

  async function pushToNotion() {
    const gasUrl = ($("input-gas-url").value || localStorage.getItem(STORAGE_KEYS.GAS_URL) || "").trim();
    const gasSecret = ($("input-gas-secret").value || localStorage.getItem(STORAGE_KEYS.GAS_SECRET) || "iching2026").trim();
    const status = $("notion-push-status");
    const btn = $("btn-push-notion");

    if (!gasUrl || !gasUrl.startsWith("https://script.google.com/")) {
      $("notion-bridge-settings").open = true;
      status.textContent = "請先展開上方設定，填入已部署的 Google Apps Script 網址（結尾為 /exec）。";
      showToast("請先設定 Google Apps Script 橋接網址");
      return;
    }

    const a = state.analysis;
    const dateVal = $("input-date").value || new Date().toISOString().slice(0, 10);
    const questionVal = $("input-question").value.trim();
    const customTitle = ($("input-notion-title").value || "").trim();
    const shortQ = questionVal ? questionVal.slice(0, 32) : `${a.benGua.fullName}→${a.zhiGua.fullName}`;
    const pageTitle = customTitle || `${dateVal} ${shortQ}（${a.benGua.name}之${a.zhiGua.name}）`;

    const tagsRaw = ($("input-notion-tags").value || "").trim();
    const tags = tagsRaw ? tagsRaw.split(/[,，、\s]+/).map((s) => s.trim()).filter(Boolean) : [];

    const movingLines = a.movingPositions.length
      ? a.movingPositions.map((p) => a.benGua.lines[p - 1].label)
      : ["無動爻"];

    let reflectionMd = "";
    if (state.reflectionHistory.length) {
      reflectionMd = state.reflectionHistory
        .map((m) => `### ${m.role === "user" ? "反思提問" : "反思引擎 V2.0 回應"}\n${m.role === "user" ? (m.display || m.text) : m.text}`)
        .join("\n\n");
    }

    const payload = {
      secret: gasSecret,
      title: pageTitle,
      date: dateVal,
      question: questionVal || "未填寫",
      benGua: a.benGua.fullName,
      zhiGua: a.zhiGua.fullName,
      tags,
      summary: extractSummaryForNotion(),
      movingLines,
      yiBian: a.yiBian.label,
      yiBianDetail: `${a.yiBian.label}（55 - ${a.yiBian.sum} = ${a.yiBian.diff}，${a.yiBian.isMoving ? "落於動爻" : "落於靜爻"}）`,
      relations: `${a.huGua.fullName} / ${a.cuoGua.fullName} / ${a.zongGua.fullName} / ${a.jiaoGua.fullName}`,
      source: state.stage1Source || "僅卦象與經傳紀錄",
      classicsMarkdown: buildClassicsOnlyMarkdown(),
      yilinKey: a.yilinKey,
      yilinPoem: a.yilinPoem,
      stage1Markdown: state.stage1Markdown || "",
      reflectionMarkdown: reflectionMd,
    };

    btn.disabled = true;
    status.textContent = "正在寫入 Notion 資料庫（對齊欄位＋建立 Toggle），請稍候...";
    try {
      // 使用 text/plain 避開瀏覽器 CORS preflight，GAS doPost 可直接解析 JSON
      const resp = await fetch(gasUrl, {
        method: "POST",
        redirect: "follow",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify(payload),
      });
      const data = await resp.json();
      if (!data.ok) {
        throw new Error(data.error || "寫入 Notion 失敗");
      }
      status.innerHTML = `寫入成功！<a href="${escapeHtml(data.url)}" target="_blank" rel="noopener" style="font-weight:700;color:var(--cinnabar);">點此開啟 Notion 頁面 ↗</a>`;
      showToast("已成功寫入 Notion 資料庫！");
    } catch (err) {
      // 本機雙擊 file:// 開啟時，Chrome 會擋 GAS 302 轉址回應讀取；自動改用 no-cors 送出寫入
      if (window.location.protocol === "file:" || String(err.message || "").includes("Failed to fetch")) {
        try {
          await fetch(gasUrl, {
            method: "POST",
            mode: "no-cors",
            headers: { "Content-Type": "text/plain;charset=utf-8" },
            body: JSON.stringify(payload),
          });
          status.innerHTML = `已送出寫入請求至 Notion！請直接前往你的 <strong>Notion「易經卜卦日記」</strong>重新整理查看（因本機雙擊 <code>file://</code> 安全限制無法回傳頁面網址；推上 GitHub Pages 後即可直接顯示開啟連結）。`;
          showToast("已送出寫入請求！請到 Notion 重新整理確認");
          return;
        } catch (err2) {
          status.textContent = `寫入失敗：${err2.message}`;
          showToast(`寫入失敗：${err2.message}`);
          return;
        }
      }
      status.textContent = `寫入失敗：${err.message}`;
      showToast(`寫入失敗：${err.message}`);
    } finally {
      btn.disabled = false;
    }
  }

  /* ================= TAB 6: HISTORY ================= */
  function loadHistory() {
    try {
      return JSON.parse(localStorage.getItem(STORAGE_KEYS.HISTORY) || "[]");
    } catch {
      return [];
    }
  }

  function saveCurrentToHistory() {
    const a = state.analysis;
    if (!a) return;
    const records = loadHistory();
    const record = {
      id: Date.now(),
      date: $("input-date").value || new Date().toISOString().slice(0, 10),
      question: $("input-question").value.trim() || "（未填寫占問事項）",
      lineValues: [...state.lineValues],
      benName: a.benGua.fullName,
      zhiName: a.zhiGua.fullName,
      yilinKey: a.yilinKey,
      yilinPoem: a.yilinPoem,
      stage1Markdown: state.stage1Markdown,
      stage1Source: state.stage1Source,
      reflectionHistory: state.reflectionHistory,
    };
    records.unshift(record);
    localStorage.setItem(STORAGE_KEYS.HISTORY, JSON.stringify(records));
    renderHistoryList();
    showToast("已存入占卦紀錄本");
  }

  function renderHistoryList() {
    const records = loadHistory();
    const container = $("history-list");
    if (!records.length) {
      container.innerHTML = '<p class="muted">目前尚無占卦紀錄。完成起卦或 AI 解卦後，可點擊上方「存入紀錄本」保存。</p>';
      return;
    }
    container.innerHTML = records
      .map(
        (r) => `
      <div class="search-result-item">
        <div class="flex-row" style="justify-content:space-between;">
          <div>
            <span class="badge badge-cinnabar">${escapeHtml(r.date)}</span>
            <strong style="margin-left:0.4rem;">${escapeHtml(r.benName)} → ${escapeHtml(r.zhiName)}</strong>
            ${r.stage1Markdown ? '<span class="badge badge-jade" style="margin-left:0.35rem;">含 AI 解卦</span>' : ""}
            ${r.reflectionHistory?.length ? '<span class="badge badge-indigo" style="margin-left:0.35rem;">含反思紀錄</span>' : ""}
          </div>
          <div class="flex-row">
            <button class="btn btn-sm" data-rec-load="${r.id}">載入檢視</button>
            <button class="btn btn-sm" data-rec-del="${r.id}">刪除</button>
          </div>
        </div>
        <div class="mt-1" style="font-size:0.9rem;">${escapeHtml(r.question)}</div>
        <div class="muted" style="font-size:0.82rem;margin-top:0.2rem;">《焦氏易林》${escapeHtml(r.yilinKey)}：${escapeHtml(r.yilinPoem)}</div>
      </div>`
      )
      .join("");

    container.querySelectorAll("[data-rec-load]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const rec = loadHistory().find((x) => x.id === Number(btn.dataset.recLoad));
        if (!rec) return;
        $("input-date").value = rec.date;
        $("input-question").value = rec.question;
        state.stage1Markdown = rec.stage1Markdown || "";
        state.stage1Source = rec.stage1Source || (state.stage1Markdown ? "歷史紀錄原解" : "");
        updateSourceBadge();
        state.reflectionHistory = rec.reflectionHistory || [];
        $("stage1-rendered").innerHTML = state.stage1Markdown
          ? renderMarkdown(state.stage1Markdown)
          : '<p class="muted">此紀錄尚無 AI 解卦內容。</p>';
        $("stage1-raw-editor").value = state.stage1Markdown;
        renderReflectionThread();
        updateAnalysis(rec.lineValues);
        switchTab("tab-reading");
        showToast("已載入歷史占卦紀錄");
      });
    });

    container.querySelectorAll("[data-rec-del]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const next = loadHistory().filter((x) => x.id !== Number(btn.dataset.recDel));
        localStorage.setItem(STORAGE_KEYS.HISTORY, JSON.stringify(next));
        renderHistoryList();
        showToast("已刪除該筆紀錄");
      });
    });
  }

  function switchTab(tabId) {
    document.querySelectorAll(".tab-btn").forEach((b) => b.classList.toggle("active", b.dataset.tab === tabId));
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.toggle("active", p.id === tabId));
  }

  function renderXiciGuide() {
    const grid = $("xici-guide-grid");
    const items = window.ICHING_VERNACULAR?.xici || [];
    if (!grid || !items.length) return;
    grid.innerHTML = items
      .map(
        (item) => `
      <div class="xici-card">
        <h4>${escapeHtml(item.title)}</h4>
        <div class="xici-quote">「${escapeHtml(item.quote)}」</div>
        <div class="vernacular-box"><span class="vernacular-tag">白話</span>${escapeHtml(item.plain)}</div>
      </div>`
      )
      .join("");
  }

  async function explainPlainWithAIOrCopy(prompt, targetEl, label) {
    const apiKey = ($("input-api-key").value || localStorage.getItem(STORAGE_KEYS.API_KEY) || "").trim();
    if (!apiKey) {
      navigator.clipboard.writeText(prompt).then(() => {
        showToast(`未設定 API Key，已複製「${label}」白話精解提示詞，可直接貼到 Gemini 或 NotebookLM！`);
      });
      if (targetEl) {
        targetEl.style.display = "block";
        targetEl.innerHTML = `<strong>提示：</strong>尚未填入 Gemini API Key，已為你複製「${escapeHtml(label)}」的白話精解提示詞，可直接貼到免費版 Gemini 或 NotebookLM 查看；若在「5. AI 雙軌解卦」填入 API Key，之後就能一鍵在此處直接產生白話解析。`;
      }
      return;
    }

    if (targetEl) {
      targetEl.style.display = "block";
      targetEl.innerHTML = "正在產生白話精解，請稍候...";
    }
    try {
      const md = await callGeminiAPI([{ role: "user", parts: [{ text: prompt }] }]);
      if (targetEl) {
        targetEl.innerHTML = renderMarkdown(md);
      }
      showToast(`已完成「${label}」白話精解`);
    } catch (err) {
      if (targetEl) {
        targetEl.innerHTML = `<span style="color:var(--cinnabar);">錯誤：${escapeHtml(err.message)}</span>`;
      }
      showToast(err.message);
    }
  }

  /* ================= BOOTSTRAP ================= */
  async function init() {
    $("input-date").value = new Date().toISOString().slice(0, 10);

    if (!window.ICHING_DATA || !window.YILIN_DATA || !window.PROMPTS_DATA) {
      document.querySelector(".main-container").innerHTML = `
        <div class="card">
          <h2 class="card-title" style="color:var(--cinnabar);">資料檔案載入失敗</h2>
          <p>請確認 <code>data/</code> 資料夾內有完整解壓縮 <code>iching_64.js</code>、<code>yilin_4096.js</code>、<code>prompts.js</code> 與 <code>iching_vernacular.js</code>。</p>
        </div>`;
      return;
    }
    defaultPrompts = window.PROMPTS_DATA;
    engine = new window.IChingEngine(window.ICHING_DATA, window.YILIN_DATA);
    renderXiciGuide();

    initSelectors();

    // Load saved API key, model & templates
    const savedKey = localStorage.getItem(STORAGE_KEYS.API_KEY);
    if (savedKey) $("input-api-key").value = savedKey;
    const savedModel = localStorage.getItem(STORAGE_KEYS.MODEL);
    if (savedModel) $("sel-gemini-model").value = savedModel;
    const savedGasUrl = localStorage.getItem(STORAGE_KEYS.GAS_URL);
    if (savedGasUrl) $("input-gas-url").value = savedGasUrl;
    const savedGasSecret = localStorage.getItem(STORAGE_KEYS.GAS_SECRET);
    if (savedGasSecret) $("input-gas-secret").value = savedGasSecret;
    const savedKbStore = localStorage.getItem(STORAGE_KEYS.KB_STORE_ID);
    if (savedKbStore) $("input-kb-store-id").value = savedKbStore;
    const savedKbEnabled = localStorage.getItem(STORAGE_KEYS.KB_ENABLED);
    if (savedKbEnabled !== null) $("cb-use-kb").checked = savedKbEnabled === "1";
    updateKbBadge();

    const tpls = getTemplates();
    $("tpl-stage1").value = tpls.stage1;
    $("tpl-stage2").value = tpls.stage2;

    if (defaultPrompts.notebooklmUrl) {
      $("header-nlm-link").href = defaultPrompts.notebooklmUrl;
      $("btn-open-nlm").href = defaultPrompts.notebooklmUrl;
    }

    // Tabs
    document.querySelectorAll(".tab-btn").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    });

    // Context inputs update prompt preview
    $("input-date").addEventListener("change", () => { $("stage1-assembled-preview").value = assembleStage1Prompt(); });
    $("input-question").addEventListener("input", () => { $("stage1-assembled-preview").value = assembleStage1Prompt(); });
    $("btn-save-record").addEventListener("click", saveCurrentToHistory);

    // Tab 1: Yarrow
    $("btn-yarrow-step").addEventListener("click", doOneYarrowChange);
    $("btn-yarrow-instant").addEventListener("click", doInstantYarrow);
    $("btn-yarrow-reset").addEventListener("click", resetYarrow);
    renderYarrowUI();

    // Tab 2: Manual
    const onTrigramChange = () => {
      const hex = engine.getHexByTrigrams($("sel-upper").value, $("sel-lower").value);
      if (hex) updateAnalysis(hex.bits.map((b) => (b === 1 ? 7 : 8)));
    };
    $("sel-upper").addEventListener("change", onTrigramChange);
    $("sel-lower").addEventListener("change", onTrigramChange);
    $("sel-hex-order").addEventListener("change", () => {
      const hex = engine.getHexById($("sel-hex-order").value);
      if (hex) updateAnalysis(hex.bits.map((b) => (b === 1 ? 7 : 8)));
    });
    $("btn-apply-manual").addEventListener("click", () => switchTab("tab-reading"));
    $("btn-clear-moving").addEventListener("click", () => {
      updateAnalysis(state.lineValues.map((v) => (v === 9 || v === 7 ? 7 : 8)));
      showToast("已將所有動爻設為靜爻");
    });
    $("btn-classic-search").addEventListener("click", runClassicSearch);
    $("input-classic-search").addEventListener("keydown", (e) => { if (e.key === "Enter") runClassicSearch(); });

    // Tab 3: Reading
    $("btn-goto-ai").addEventListener("click", () => switchTab("tab-ai"));
    $("btn-copy-yilin").addEventListener("click", () => {
      const text = `${state.analysis.yilinKey}：${state.analysis.yilinPoem}`;
      navigator.clipboard.writeText(text).then(() => showToast("已複製《焦氏易林》占詩"));
    });

    $("btn-explain-yilin-reading").addEventListener("click", () => {
      const a = state.analysis;
      const q = $("input-question").value.trim() || "（一般綜合運勢）";
      const prompt = `請用淺顯生動的臺灣繁體中文白話，解析《焦氏易林》【${a.yilinKey}】（${a.benGua.fullName}變${a.zhiGua.fullName}）的占詩：\n「${a.yilinPoem}」\n\n問事背景：${q}\n\n請依序說明：1. 逐句白話翻譯 2. 典故或自然意象說明 3. 對應這件事的吉凶提醒與實務建議（約 200～300 字）。`;
      explainPlainWithAIOrCopy(prompt, $("yilin-reading-plain"), `焦氏易林 ${a.yilinKey}`);
    });

    $("btn-explain-moving-lines").addEventListener("click", () => {
      const a = state.analysis;
      const focusLines = a.movingPositions.length
        ? a.movingPositions.map((p) => a.benGua.lines[p - 1])
        : [a.yiBian.lineObj];
      const text = focusLines.map((ln) => `- ${ln.label}：${ln.text}（小象：${ln.xiaoxiang}）`).join("\n");
      const prompt = `請用淺顯易懂的臺灣繁體中文白話，解析《易經》「${a.benGua.fullName}」本次關鍵爻：\n${text}\n\n請依序說明：1. 白話翻譯 2. 核心處境與轉折點 3. 給當事人的具體行動建議（約 200～320 字）。`;
      explainPlainWithAIOrCopy(prompt, $("moving-lines-plain"), `${a.benGua.fullName} 關鍵爻`);
    });

    // Tab 4: Yilin
    $("yilin-sel-ben").addEventListener("change", updateYilinLookup);
    $("yilin-sel-zhi").addEventListener("change", updateYilinLookup);
    $("btn-sync-yilin-current").addEventListener("click", () => {
      $("yilin-sel-ben").value = state.analysis.benGua.name;
      $("yilin-sel-zhi").value = state.analysis.zhiGua.name;
      updateYilinLookup();
      showToast("已同步目前占卦之本卦與之卦");
    });
    $("btn-explain-yilin-lookup").addEventListener("click", () => {
      const ben = $("yilin-sel-ben").value;
      const zhi = $("yilin-sel-zhi").value;
      const key = `${ben}之${zhi}`;
      const poem = engine.yilin[key] || "";
      const prompt = `請用淺顯生動的臺灣繁體中文白話，解析《焦氏易林》【${key}】的占詩：\n「${poem}」\n\n請依序說明：1. 逐句白話翻譯 2. 典故或自然意象說明 3. 生活／商戰實務上的提醒（約 200～300 字）。`;
      explainPlainWithAIOrCopy(prompt, $("yilin-lookup-plain"), `焦氏易林 ${key}`);
    });
    $("btn-yilin-search").addEventListener("click", runYilinSearch);
    $("input-yilin-search").addEventListener("keydown", (e) => { if (e.key === "Enter") runYilinSearch(); });

    // Tab 5: AI Dual Track
    $("btn-copy-stage1").addEventListener("click", () => {
      const text = assembleStage1Prompt();
      $("stage1-assembled-preview").value = text;
      navigator.clipboard.writeText(text).then(() => showToast("已複製第一階段解卦提示詞，可直接貼到 NotebookLM！"));
    });
    $("btn-copy-stage2-prompt").addEventListener("click", () => {
      const { stage2 } = getTemplates();
      const orig = (state.stage1Markdown || $("stage1-raw-editor").value || "").trim();
      const payload = orig ? `${stage2}\n\n---\n【待反思原解】\n${orig}` : stage2;
      navigator.clipboard.writeText(payload).then(() => showToast("已複製第二階段反思引擎 V2.0 提示詞"));
    });

    $("btn-save-apikey").addEventListener("click", () => {
      const k = $("input-api-key").value.trim();
      localStorage.setItem(STORAGE_KEYS.API_KEY, k);
      localStorage.setItem(STORAGE_KEYS.MODEL, $("sel-gemini-model").value);
      showToast(k ? "API Key 已安全儲存於本機瀏覽器" : "已儲存模型設定");
    });
    $("btn-clear-apikey").addEventListener("click", () => {
      localStorage.removeItem(STORAGE_KEYS.API_KEY);
      $("input-api-key").value = "";
      showToast("已清除本機儲存的 API Key");
    });
    $("sel-gemini-model").addEventListener("change", () => {
      localStorage.setItem(STORAGE_KEYS.MODEL, $("sel-gemini-model").value);
    });

    $("btn-kb-create").addEventListener("click", kbCreateStore);
    $("btn-kb-list").addEventListener("click", kbListStores);
    $("btn-kb-upload").addEventListener("click", kbUploadFiles);
    $("btn-kb-refresh-docs").addEventListener("click", kbListDocuments);
    $("btn-kb-save").addEventListener("click", () => {
      localStorage.setItem(STORAGE_KEYS.KB_STORE_ID, $("input-kb-store-id").value.trim());
      localStorage.setItem(STORAGE_KEYS.KB_ENABLED, $("cb-use-kb").checked ? "1" : "0");
      updateKbBadge();
      showToast("已儲存專屬知識庫設定於本機瀏覽器");
    });
    $("btn-kb-clear").addEventListener("click", () => {
      localStorage.removeItem(STORAGE_KEYS.KB_STORE_ID);
      $("input-kb-store-id").value = "";
      updateKbBadge();
      showToast("已清除知識庫設定");
    });
    $("cb-use-kb").addEventListener("change", () => {
      localStorage.setItem(STORAGE_KEYS.KB_ENABLED, $("cb-use-kb").checked ? "1" : "0");
      updateKbBadge();
    });
    $("btn-run-stage1").addEventListener("click", runStage1AI);
    $("btn-save-gas").addEventListener("click", () => {
      localStorage.setItem(STORAGE_KEYS.GAS_URL, $("input-gas-url").value.trim());
      localStorage.setItem(STORAGE_KEYS.GAS_SECRET, $("input-gas-secret").value.trim());
      showToast("已將 Notion 橋接設定安全儲存於本機瀏覽器");
    });
    $("btn-clear-gas").addEventListener("click", () => {
      localStorage.removeItem(STORAGE_KEYS.GAS_URL);
      localStorage.removeItem(STORAGE_KEYS.GAS_SECRET);
      $("input-gas-url").value = "";
      $("input-gas-secret").value = "";
      showToast("已清除 Notion 橋接設定");
    });
    $("btn-push-notion").addEventListener("click", pushToNotion);
    $("btn-export-md").addEventListener("click", () => exportFullMarkdown("standard"));
    $("btn-export-notion-toggle").addEventListener("click", () => exportFullMarkdown("notion_toggle"));
    $("btn-copy-notion").addEventListener("click", () => {
      const md = buildReportMarkdown("notion_copy");
      navigator.clipboard.writeText(md).then(() => {
        showToast("已複製 Notion 排版！貼上後可把各標題轉成 Toggle heading");
      });
    });
    $("btn-apply-raw-stage1").addEventListener("click", () => {
      state.stage1Markdown = $("stage1-raw-editor").value.trim();
      state.stage1Source = "軌道 B：NotebookLM《易經解析》反貼";
      updateSourceBadge();
      $("stage1-rendered").innerHTML = renderMarkdown(state.stage1Markdown);
      showToast("已套用軌道 B 原解，可接續反思或匯出 Notion");
    });

    document.querySelectorAll("#reflection-mode-pills .mode-pill").forEach((pill) => {
      pill.addEventListener("click", () => {
        const mode = pill.dataset.mode;
        runReflectionTurn(`請使用模式 ${mode} 對上述解卦報告進行反思。`, `啟動反思模式：${pill.textContent}`);
      });
    });

    $("btn-send-followup").addEventListener("click", () => {
      const val = $("input-reflection-followup").value.trim();
      if (!val) return;
      $("input-reflection-followup").value = "";
      runReflectionTurn(val);
    });
    $("input-reflection-followup").addEventListener("keydown", (e) => {
      if (e.key === "Enter") $("btn-send-followup").click();
    });
    $("btn-reset-reflection").addEventListener("click", () => {
      state.reflectionHistory = [];
      renderReflectionThread();
      $("stage2-status").textContent = "";
      showToast("已重設反思對話");
    });

    $("btn-save-templates").addEventListener("click", () => {
      localStorage.setItem(STORAGE_KEYS.TPL_STAGE1, $("tpl-stage1").value);
      localStorage.setItem(STORAGE_KEYS.TPL_STAGE2, $("tpl-stage2").value);
      $("stage1-assembled-preview").value = assembleStage1Prompt();
      showToast("已儲存自訂提示詞模板");
    });
    $("btn-reset-templates").addEventListener("click", () => {
      localStorage.removeItem(STORAGE_KEYS.TPL_STAGE1);
      localStorage.removeItem(STORAGE_KEYS.TPL_STAGE2);
      $("tpl-stage1").value = defaultPrompts.stage1Template;
      $("tpl-stage2").value = defaultPrompts.stage2Template;
      $("stage1-assembled-preview").value = assembleStage1Prompt();
      showToast("已還原預設提示詞");
    });

    // Tab 6: History
    $("btn-export-all-json").addEventListener("click", () => {
      const data = JSON.stringify(loadHistory(), null, 2);
      const blob = new Blob([data], { type: "application/json;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `易經占卦紀錄備份_${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
    });
    $("btn-clear-history").addEventListener("click", () => {
      if (!confirm("確定要清空所有本機占卦紀錄嗎？")) return;
      localStorage.removeItem(STORAGE_KEYS.HISTORY);
      renderHistoryList();
      showToast("已清空占卦紀錄");
    });

    // Modal: 卦序歌
    $("btn-open-song").addEventListener("click", () => $("modal-song").classList.add("open"));
    $("btn-close-song").addEventListener("click", () => $("modal-song").classList.remove("open"));
    $("modal-song").addEventListener("click", (e) => {
      if (e.target.id === "modal-song") $("modal-song").classList.remove("open");
    });

    // Initial render
    updateAnalysis(state.lineValues);
    updateYilinLookup();
    renderReflectionThread();
    renderHistoryList();
  }

  document.addEventListener("DOMContentLoaded", init);
})();
