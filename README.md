# LINE 多頁電子名片

LIFF + shareTargetPicker，用個人 LINE 傳出多頁 Flex 名片。

- 一個 LIFF 網址，用 `?id=<名片id>` 分人
- 名片資料放在 Supabase `business_cards` 表（一人一筆，`data` 欄是名片內容）
- 改 `index.html` 裡的 `LIFF_ID` 後即可使用
- `form.html`：客戶資料表，網址 `https://liff.line.me/2013360912-qxw0LPjh/form.html`
- `supabase/functions/namecard-submit`：表單後端，照片存 `namecard-photos`，收件存 `namecard_submissions`，並產生 `active=false` 的草稿。改完要另外部署到 Supabase
- 2026-12-28 正式開放。要測試時，把 `form.html` 和 `namecard-submit` 的 `TEST_MODE` 都改成 `true`
- 有人送出時，經 Make 情境「電子名片表單 → LINE 通知（失敗改寄 Email）」通知 LAN，webhook 網址在 `app_settings` 的 `namecard_notify_webhook`
