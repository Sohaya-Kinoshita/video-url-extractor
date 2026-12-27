# Video URL Extractor

Cloudflare Pages + Pages Functionsで動く、Webページ内の動画URL抽出ツールです。静的HTMLに含まれる `.mp4`、`.m3u8`、`video` / `source` タグ、埋め込みURLを対象にしています。

## Cloudflare PagesのBuild settings

```text
Framework preset: None
Build command: exit 0
Build output directory: public
```

`wrangler.toml` でも `pages_build_output_dir = "public"` を指定しています。

## 動作確認用URL

デプロイ後、抽出フォームには次のように自分のPages URLの末尾に `/sample.html` を付けて入力します。

```text
https://<your-project>.pages.dev/sample.html
```

カスタムドメイン設定後は次の形式でも確認できます。

```text
https://<your-domain>.dev/sample.html
```

次のような短縮ページにも対応しています。

```text
https://video.twimg-image.com/jVU9c2
https://t.co/2YTXpnPofC
https://twimg.com.pl/d/ZHrNY3
https://twitmg.online/d/uypLsJ
https://video.twimg.jp/d/0604
```

`gofile.io` は、フォルダー一覧のAPIを有料アカウント限定にしているため、動画を取得できないことがあります。その場合は理由を画面に表示します。

## 保存リスト

保存リストの上部にある「表示中のリンクを確認」で、動画URLの現在の応答を確認できます。読み込み済みの動画を最大3件ずつ確認します。有効（動画データまたはHLS配信リストの応答）、リンク切れ（HTTP 404/410）、判定不可（アクセス制限・通信失敗・HTML応答など）を表示します。先頭の最大1 KBだけを読み取り、動画全体やHLSの全セグメントの再生は検証しません。保存リストでは判定結果と確認日時をDBに記録します。署名の期限が切れた場合は元ページを再探索してください。

抽出履歴の解析リンク、開いた動画、保存動画には「☆」で★を付けられます。「★付きのみ」で絞り込めます。同じ解析URLの★は履歴全体で共通です。開いた動画の★は保存リストの★とは別で、動画URLの署名が変わっても引き継ぎます。★と保存動画の確認結果は別の端末でも引き継がれ、再保存や旧データの取り込みで消えません。

既存環境へ反映する際は、デプロイ前に `wrangler d1 migrations apply video-url-extractor-db --remote` で `0002_favorites_link_checks.sql` を適用してください。

抽出結果の「記憶」ボタンを押すと、動画URLとタイトルをCloudflare D1に保存します。保存リストにはタイトルを表示し、タイトルがない動画（タイトル保存に対応する前に記憶した動画を含む）はURLを表示します。もう一度「記憶」するとタイトルも保存されます。パスワードでログインすると、別の端末からも同じ保存リストを確認、再度開く、削除できます。削除の前には確認を表示します。動画ファイル自体はDBに保存しません。

以前のブラウザ内保存データが残っている場合、保存リストに「この端末の保存リストを取り込む」が表示されます。同じブラウザ・同じURLでログインして取り込んでください。元データは消さず、同じURLは重複させません。途中で失敗した場合も再実行でき、DBの新しい保存内容は古いデータで上書きしません。

履歴は「探索したページ」と「開いた動画」のタブに分かれています。同じ入力URLの探索と、同じ取得元から開いた動画をそれぞれ1件にまとめ、回数・最終日時・取得できたサムネイルを表示します。動画URLの署名や有効期限（`X-Amz-*`、`token`、`expires` など）や、再生開始位置（`#t=0.1` など）だけが違う場合も同じ動画として扱い、開いた時に最新のURLへまとめます。`id` など他の値やタイトルが違う動画はまとめません。`vid.vidly.me` の動画は、サムネイルの記録がなくても動画URLから補います。「表示順」は探索ページでは初回の順、動画では取得元ごとの探索結果の並び順です。「探索したページ」の上部にある「表示中のリンクを確認」はページを探索し直し、動画を見られなければ（HTTP 404、動画が0件、動画（5件以下の場合に確認）がすべてリンク切れ、アクセス制限、通信失敗など）一覧から隠します。隠したページは「非表示のページ」で確認でき、そこでも同じ操作で確認できます。日本時間で別々の日に5回続けて見られなければ履歴から削除します。同じ日の確認は1回と数え、途中で見られるようになれば数え直して一覧に戻します。★付きのページは隠さず、削除もしません。「開いた動画」も同じ仕組みで、動画URLの応答を確認し、見られない動画（リンク切れ、署名の期限切れなどのアクセス制限、通信失敗など）を「非表示の動画」へ移し、別々の日に5回続けば削除します。埋め込みページは、ページの応答があれば見られると判定します。もう一度開いた動画は、次の確認まで一覧に戻します。確認は探索回数に数えません。「再探索」は以前のURLをフォームに戻します。項目ごとの削除もできます。

```text
https://<your-project>.pages.dev/saved.html
```

HLS（`.m3u8`）の動画では「MP4」から同じタブで変換画面を開き、「変換スタート」を押してから変換します。画面を開いた時や、戻る・進むで画面に戻った時には自動で変換を開始しません。画質を変えずにMP4として視聴・保存できます。「再生」は変換せず元の配信URLを再生します。変換はブラウザ内のWorkerで行います。iPhoneでは準備完了後に「MP4を保存」を押してください。

MP4変換はH.264/AACのMPEG-TSによる完結したHLS動画（最大300セグメント、128 MBまで）に対応します。暗号化、ライブ配信、fMP4セグメント、バイト範囲指定、途中で形式が切り替わる動画は対象外です。対応しない場合は「元のURLから開く」で配信元を開けます。従来の `/api/download?url=<HLS URL>` によるTS保存も引き続き利用できます。

MP4への再格納には同梱のMediabunny 1.62.0（MPL-2.0）を使用します。iPhone Safariなどでの互換性を高めるため、ストリーミング用の分割MP4ではなく、映像・音声のサンプルテーブルを持つ通常のMP4（Fast Start）を書き出します。再エンコードは行いません。配布物、ライセンス、ソースの参照先は `public/vendor/` にあります。

「再生」は一覧の上に重ねたプレーヤーで開くため、閉じる（または「戻る」を押す）と元の一覧に戻ります。この画面で再生できない形式や埋め込みページは別タブで開きます。抽出ページでは直近の抽出結果を `sessionStorage` と `localStorage` に一時保存します。同じタブではそのタブの結果を、別のタブやブラウザを開き直した時は24時間以内の最新の結果を復元します。ログアウトすると消えます。

ホーム画面に追加すると、`app.webmanifest` の設定により全ページをブラウザのバーなしで表示します。設定は追加した時に読み込まれるため、変更した場合はホーム画面から削除して追加し直してください。

URL欄に貼り付けるか「ペースト」を押すと、自動で探索が始まります。探索では入力ページに加え、リンク先を1階層・最大8ページまで解析します。動画に対応するタイトルやファイル名が取得できた場合は、抽出結果にURLの代わりに表示します。

対応済みのVilolo系ページ、および同じ短い共有ID形式の互換ページでは、動画下部に表示される関連動画リストもスクロール相当で最大100件まで検出します。既知ドメイン以外でも、`https://example.com/AbC123` のような1階層の短いIDページは互換APIを試し、API側で一致した場合だけ結果に含めます。`/d/uypLsJ` のような英字だけのIDや `/d/0604` のような数字だけのIDも、同じサイトの公開 `api.php` を判別して利用します。署名付き動画URLのクエリは変更しません。期限切れの場合は元のページを再探索してください。

`video.twimg.jp` 系のファイル一覧では、`fm-row` と署名付き `/go/` リンクから公開プレーヤーまでたどり、実際の `<video>` / `<source>` のURLを取得します。同じ構造の別ドメインにも対応します。ファイル名やプレーヤーページの拡張子から配信URLを推測しません。サブフォルダーは動画として扱いません。iframe内の公開プレーヤーも1階層・最大3件まで解析します。

外部へのリクエストはリダイレクト・リンク先探索を含め1回の探索全体で最大40回です。上限に達した場合は取得済み結果と注意文を表示します。一覧の残りが必要な場合は、そのページを直接指定して再探索してください。

### ブラウザ確認が必要なサイト

ブラウザ確認が必要なページは、サーバーからの自動取得ができないことがあります。その場合は抽出画面にエラーを表示します。

Gofileの公開共有フォルダ（`https://gofile.io/d/<id>`）では、フォルダ内の動画ファイルをAPI経由で検出します。パスワード付き、期限切れ、非公開の共有フォルダは検出できません。

対応ドメイン例: `video.twimg-image.com`、`video.twimgx.com`、`twimg.com.pl`、`twitmg.online`、`video.twimg.jp`、`cdn*.mvfile.com`、`cdn*.twimg-media.com`、`cdn*.image-share.cc`、`gofile.io`

配信元APIのファイル名やタイトル（例: `movie.mp4`）は動画URLとして扱いません。実際の配信用URLを抽出し、ファイル名から存在しない `.mp4` リンクが生成されることを防ぎます。

## 専用DBとログインの設定

1. `wrangler login --scopes account:read user:read d1:write pages:write` で接続します。
2. `wrangler.toml` の `DB` に専用D1を指定します。このプロジェクトでは `video-url-extractor-db` を作成済みです。
3. `wrangler d1 migrations apply video-url-extractor-db --remote` を実行します。
4. `node scripts/create-owner-password.mjs` で256ビットのランダムパスワードを生成します。既存ファイルがあれば上書きしません。
5. `.dev.vars` の `OWNER_PASSWORD_SHA256` の値を、Pagesプロジェクトの同名の**シークレット**に設定します。`wrangler pages secret put OWNER_PASSWORD_SHA256 --project-name video-url-extractor` でも設定できます。
6. GitHubの `main` に反映してデプロイします。パスワードは `owner-access.local.txt` を開いて確認し、安全な場所に保管してください。

生成される `.dev.vars`、`owner-access.local.txt`、`.local/` はGitの対象外です。平文パスワードはCloudflareへ設定せず、256ビットのランダム値のSHA-256だけをシークレットとして保持します。この方式を人が考えた短いパスワードに流用しないでください。パスワード用ハッシュを変更すると既存のログインも無効になります。プレビュー環境には本番DB・シークレットを割り当てず、未設定時は専用画面・APIを503で閉じます。

ログイン状態はHttpOnly・Secure・SameSite=StrictのCookieで30日間保持し、DBにはCookieトークンのハッシュを保存します。ログアウト時にトークンを無効化します。ログイン試行はIPごとに15分間5回までに制限し、変更APIは同じサイトからの送信だけを受け付けます。DBやシークレットが未設定の場合、APIは公開状態に戻りません。

### ローカル確認

Node.jsが入っている環境で実行します。

```powershell
cd C:\Users\izumi\VideoFinder\video-url-extractor
npm install
wrangler d1 migrations apply video-url-extractor-db --local
npm run dev
```

表示されたローカルURLをブラウザで開きます。

Node.js 24では `node local-dev.mjs` でも起動できます。実際のSQLiteと同じ認証・APIを使用し、データは `.local/storage.sqlite` に保存します。本番DBは変更しません。上記で生成した `.dev.vars` とパスワードを使用します。

## テスト

```powershell
npm test
```

## API

```http
POST /api/extract
Content-Type: application/json

{
  "url": "https://example.com/video-page"
}
```

レスポンス例:

```json
{
  "pageUrl": "https://example.com/video-page",
  "count": 1,
  "results": [
    {
      "url": "https://cdn.example.com/movie/index.m3u8",
      "kind": "hls",
      "source": "HTML text scan"
    }
  ]
}
```

## 公開時の注意

このツールは公開WebページのHTML解析を目的にしています。ログインが必要なページ、DRMで保護された動画、JavaScript実行後にだけ生成されるURLは検出できない場合があります。著作権および各サイトの利用規約を守って利用してください。
