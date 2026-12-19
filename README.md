# 易經占筮習易工作室（I Ching Divination Studio）V5

個人專屬的易經占卜、全離線 64 卦＋384 爻白話經傳、《焦氏易林》4,096 首檢索、AI 雙軌解卦反思、**Gemini File Search 專屬易經知識庫（RAG）**與 **Notion 資料庫一鍵直寫工具**。

## V5 更新重點

- **軌道 A 升級：掛載個人專屬易經知識庫（Gemini File Search Store）**：
  - 支援在網頁上直接建立、選擇、上傳與管理您的私人雲端易經知識庫（支援 PDF、DOCX、TXT、MD、JSON、CSV 批次上傳，免費方案上限 1 GB，單檔最高 100 MB，永久保存直到手動移除）。
  - 開啟「解卦時檢索知識庫」後，軌道 A 解卦會自動從您的書稿（例如劉君祖《完全破解易經密碼》、個人易經筆記等）檢索相關段落，並在報告尾端自動附上「📚 本次解卦引用之專屬知識庫來源」（含文件名稱與頁碼）。
  - **隱私與安全保障**：知識庫與您的 Google AI Studio API Key 嚴格綁定（跨專案無法存取），API Key 與 Store ID 僅儲存在您自己的瀏覽器 `localStorage`，絕不寫入程式碼或公開至 GitHub。本機雙擊 `index.html` 與 GitHub Pages 皆可使用。
- **方案 1：網頁一鍵直寫 Notion 資料庫（自動填滿 7 個欄位＋原生 Toggle）**：
  - 內含 `notion-bridge/Code.gs` 與 `notion-bridge/Notion串接設定教學.md`（約 5 分鐘完成設定）。
  - 自動對齊您的 Notion 資料庫欄位：標題、`卦名`、`日期`、`標籤`、`之卦`、`總結`、`動爻`、`宜變之爻(宜爻)`。
  - 自動建立頂部 Callout 摘要＋四大原生 Notion Toggle 折疊區塊（卦象經傳白話、焦氏易林、第一階段解卦報告、第二階段反思紀錄）。
- **全離線免 API 白話說明**：完整 64 卦（卦辭、大象、彖傳、現代實務提醒）＋全部 384 爻白話＋《繫辭傳》6 則名句導讀。
- **明確雙軌導覽**：軌道 A（站內 Gemini API＋可選專屬知識庫 RAG 一條龍）vs. 軌道 B（NotebookLM 完整筆記體系＋結果反貼）。

## 專案檔案

```text
iching-studio/
├── index.html
├── css/style.css
├── js/
│   ├── iching-engine.js
│   └── app.js
├── data/
│   ├── iching_64.js
│   ├── iching_vernacular.js
│   ├── iching_yao_plain_1.js
│   ├── iching_yao_plain_2.js
│   ├── yilin_4096.js
│   └── prompts.js
├── notion-bridge/
│   ├── Code.gs                    # 貼入 Google Apps Script 的橋接程式
│   └── Notion串接設定教學.md      # 5 分鐘逐步設定教學
└── README.md
```
