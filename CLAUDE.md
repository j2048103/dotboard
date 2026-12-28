# 給 AI 助理的安裝與維護說明（Claude Code／ChatGPT Codex 共用）

這個資料夾是一套「課堂互動白板」網站（學生免註冊、即時同步、快問快答、觀摩互評、課後匯出），
要架在使用者**自己的 Cloudflare 帳號**（免費方案即可）。使用者多半是不會寫程式的老師，請全程用**繁體中文、白話**說明，
一次只請他做一件事，並告訴他做完會看到什麼畫面。

## 使用者說「幫我安裝」時

**建議做法：打開網頁版安裝精靈，陪使用者做完。**它已經處理了全部步驟（名字和樣子 → Cloudflare → 網址 → 上線 → Google 登入 → 雲端硬碟），
Google 的用戶端檔案、Gmail 都由使用者在精靈網頁上自己選、自己填，不會經過聊天。

1. 確認 `node -v` 是 22.19 以上（不夠新的話見下面「指令列做法」第 1 步），然後在背景執行 `node setup/web.mjs`（不要關掉它）。
2. 它會打開瀏覽器，並在視窗印出 `http://127.0.0.1:…/#…` 的網址。沒有自動打開時，把整行網址（含 # 後面）給使用者。
3. 使用者卡住時，請他說畫面上寫什麼。錯誤訊息可以展開「看原始訊息」，也有「複製訊息去問 AI 助理」按鈕。
4. `node setup/setup.mjs status` 可以看目前做到哪裡。

不要請使用者把 Google 的 JSON 檔、用戶端密碼貼到聊天裡，也不要代為輸入。

### 指令列做法（網頁打不開，或使用者希望你直接操作時）

依序做下面的事。每一步完成就用一句話回報，遇到錯誤先自己判斷原因、修正後重試，不要把技術細節丟給使用者。

1. **檢查工具**：`node -v` 需要 22.19 以上（Cloudflare 工具的要求）。沒有的話：
   - Windows：`winget install -e --id OpenJS.NodeJS.LTS`（裝完要開新的終端機）
   - Mac：`brew install node`，沒有 Homebrew 就請使用者到 https://nodejs.org 下載 LTS 版
   然後在本資料夾執行 `npm install`。
2. **在聊天裡問使用者**（一次問完，附上建議值）：
   - 網站中文名稱、英文名稱（可不要）
   - 主色調：violet 紫羅蘭／ocean 海洋藍／sunset 夕陽橘／sakura 櫻花粉／berry 番茄紅／forest 森林綠／ink 墨色簡約
   - 網站圖示：內建圖案（auto）、自己的圖片（image，請他給檔案路徑或把圖片放進資料夾）、一兩個字（text）
   - 頁尾個人標籤：要不要放；標籤文字、前面的表情符號、版權文字、標語、連結網址
   - 網站英文代號（小寫英文數字減號，會變成網址 `代號.帳號名.workers.dev`）；有沒有已加到 Cloudflare 的自有網域（大部分人沒有，預設當作沒有，用免費的 workers.dev 網址即可）
   - 最高管理者的 Gmail（通常是他自己）
3. 把答案寫成 `site.config.json`（格式見 `site.config.example.json`），執行
   `node setup/setup.mjs brand`。
4. 設定 Cloudflare 名稱：編輯 `wrangler.jsonc` 的 `"name"`；有自有網域就加
   `"routes": [{ "pattern": "網域", "custom_domain": true }]`。
5. **登入 Cloudflare**：執行 `npx wrangler login`（會開瀏覽器，請使用者登入或免費註冊後按 Allow）。
   用 `npx wrangler whoami` 確認。
6. **上線**：`node setup/setup.mjs deploy --yes --subdomain <名字>`。`--subdomain` 是這個 Cloudflare 帳號的免費網址名字
   （網址會是 `代號.名字.workers.dev`，帳號第一次上線才需要，取了不能改），先問使用者要用什麼名字（小寫英文數字減號）。
   名字被別人用走時精靈會改問使用者，請他換一個。記下網址。
7. **Google 登入**（老師建立看板需要）：請使用者照下面做，把「用戶端 ID」貼給你：
   1. https://console.cloud.google.com/projectcreate 建立專案
   2. https://console.cloud.google.com/auth/overview →「開始」：應用程式名稱、支援 Email → 目標對象「外部」→ 聯絡資訊 → 建立
   3. https://console.cloud.google.com/auth/clients/create →「網頁應用程式」
      - 已授權的 JavaScript 來源：`網站網址`
      - 已授權的重新導向 URI：`網站網址/api/drive/callback`
   4. https://console.cloud.google.com/auth/branding（品牌頁，沒填的話下一步的發布按鈕可能是灰的）：
      - 應用程式首頁：`網站網址/`
      - 應用程式隱私權政策連結：`網站網址/privacy/`（網站已經有這一頁）
      - 應用程式服務條款連結：`網站網址/terms/`（網站已經有這一頁）
      - 已授權網域：網站的主網域（免費網址是 `名字.workers.dev`，自有網域例如 `myschool.tw`），沒有就新增
      - 不要上傳標誌（不然要送 Google 驗證），按「儲存」
   5. https://console.cloud.google.com/auth/audience →「發布應用程式」→「確認」。按鈕還是灰的，先確認品牌頁都儲存了；
      還是不行，請他在同一頁的「測試使用者」加入自己和其他老師的 Gmail 先使用（有連接雲端硬碟的話，大約每 7 天要重新連接一次）。
      免費的 workers.dev 網址能不能通過品牌頁還沒有實際試過，不要跟使用者保證。
   然後執行 `node setup/setup.mjs google --client-id <用戶端ID>`。
8. **最高管理者**：`node setup/setup.mjs admin --email <Gmail>`（存在 Cloudflare 加密設定，不寫進檔案）。
9. **（選用）Google 雲端硬碟存學生檔案**：請使用者先在 https://console.cloud.google.com/apis/library/drive.googleapis.com 按「啟用」，
   再請他**自己**在終端機執行 `node setup/setup.mjs drive` 貼上用戶端密碼（**不要請他把密碼貼到聊天裡**）。
   最後用 Gmail 登入 `網站網址/admin` →「儲存空間」→「連接 Google 雲端硬碟」。
10. 打開網站確認：首頁正常、用 Gmail 登入後可以建立看板、手機用 QR Code 可以加入。

使用者也可以不靠 AI，直接雙擊「開始安裝-Windows.bat」或「開始安裝-Mac.command」，會打開網頁版安裝精靈，一步步帶他做完。
`node setup/setup.mjs`（不加參數）是同一套流程的文字版，一問一答。

## 之後的維護

- 改名稱／配色／圖示／頁尾：改 `site.config.json` → `node setup/setup.mjs brand` → `node setup/setup.mjs deploy --yes`
- 每次部署前：`public/sw.js` 的 `CACHE_NAME` +1（`brand` 會自動做）。
- **更新到新版安裝包**：請使用者把新版 ZIP 放進這個資料夾，雙擊安裝檔，在精靈網頁按「更新到新版」（或執行 `node setup/setup.mjs update`）。精靈會把 ZIP 解到暫存資料夾，由新版程式讀出舊設定（`setup/state.json`、`setup/applied.json`、`wrangler.jsonc` 的 name／GOOGLE_CLIENT_ID／routes、圖示檔），套到新版後把舊程式搬進「舊版備份-日期」資料夾再上線。不要手動用新版檔案覆蓋這個資料夾（會蓋掉 `wrangler.jsonc` 與 `setup/applied.json`）；萬一已經覆蓋，雙擊安裝檔（或執行 `node setup/setup.mjs`），精靈會偵測並找回設定。
- **移除網站**：在 Cloudflare 主控台刪除這個 Worker（看板資料會一起刪除、不能復原，先提醒使用者匯出作品），雲端硬碟資料夾與 Google 第三方存取權請使用者自己處理，本機資料夾移到資源回收筒。不要替使用者執行刪除指令，請他自己在主控台操作。
- 本機測試：複製 `.dev.vars.example` 為 `.dev.vars`，執行 `npm run dev`，開 http://localhost:8795 ；`node scripts/smoke.mjs` 跑後端測試。

## 架構（改程式前先看）

- Cloudflare Worker（`src/worker.js`）＋靜態網頁（`public/`，純 ES modules，無建置步驟）。
- 資料全部存在 Durable Object 內建 SQLite：`BoardRoom`（每個看板一個，WebSocket 即時同步）、`Directory`（使用者、老師白名單、登入、看板清單）。不使用 D1、R2。
- Google 登入：前端取得 ID token，Worker 驗證後發 HttpOnly cookie。角色：super（secret `ADMIN_EMAILS`）＞ admin／teacher（管理後台白名單）＞ member。學生不需帳號。
- 選用的 Google 雲端硬碟儲存在 `src/drive.js`（權限 `drive.file`，refresh token 存在 Directory）。
- 介面文字一律繁體中文（台灣用語）；圖示用 Lucide（`public/js/icons.js`），不要用 emoji 當按鈕圖示；配色用 CSS 變數 `--accent*`。

## 規則

- **絕不**把使用者的密碼、用戶端密碼、Email 寫進檔案或貼到聊天紀錄以外的地方；secret 一律用 `wrangler secret put`。
- 刪除使用者的檔案前一定要先問。
- 錯誤訊息用白話告訴使用者「發生什麼事、要怎麼做」。
