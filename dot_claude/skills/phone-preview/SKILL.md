---
name: phone-preview
description: 手元の dev サーバーの画面を、スマートフォンの実機で開いて触れるようにするときに使う。Tailscale の tailscale serve で、自分の tailnet の端末だけに出す。
---

# phone-preview

Mac とスマートフォンは同じ tailnet に入っていて、tailnet の Serve と HTTPS は有効にしてある。`tailscale status` と `tailscale serve` はサンドボックスの外で動き、dev サーバーはサンドボックスの中で listen できる。

## 手順

1. この Mac の名前を取る。`Self.DNSName` の末尾のドットを外したものが URL のホストになる。

   ```bash
   tailscale status --json
   ```

2. dev サーバーを `127.0.0.1` の決まったポートで、`run_in_background` で起動し、1 の名前を許すホストとして渡す。ここでは Claude Desktop の `preview_start` を使わない。1 の名前を `.claude/launch.json` に書くことになり、公開するリポジトリに入るおそれがある。

   ```bash
   __VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS=<名前> pnpm exec vite dev --host 127.0.0.1 --port 5287 --strictPort
   ```

   Next.js は `next.config` の `allowedDevOrigins` で許す。名前を設定ファイルに書かず、環境変数から読む 1 行（`allowedDevOrigins: process.env.DEV_ORIGIN ? [process.env.DEV_ORIGIN] : []`）を足す。確認のためだけに足したのなら、終わったら戻す。

   ```bash
   DEV_ORIGIN=<名前> pnpm exec next dev -H 127.0.0.1 -p 5287
   ```

3. そのポートを tailnet に出す。

   ```bash
   tailscale serve --bg 5287
   ```

4. Bash の `allowed_domains` に名前を入れて `curl -s -o /dev/null -w '%{http_code}' https://<名前>/<見せるパス>` を実行し、200 が返ってから URL をユーザーに伝える。

serve の設定は Tailscale に残るので、次からは同じポートで dev を起動するだけで同じ URL で開ける。止めるときは `tailscale serve --https=443 off`。

## Gotcha

- `--host 0.0.0.0` や `--host` だけの指定にしない。サンドボックスは localhost 以外での listen も許すので、同じ Wi-Fi の他人から届く。`--host` を省くと vite が `::1` だけで待ち受けることがあり、`127.0.0.1` へ中継する serve から届かない。
- `__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS` は vite の内部の環境変数で、`server.allowedHosts` に足される。公開の API ではないので、「Blocked request. This host is not allowed」が出たら、入っている vite にまだあるかを確かめる。ほかの dev サーバーは、それぞれの許可ホストの設定を使う。
- Next.js は、許していない名前で開いてもページを 200 で返し、HMR の接続だけを拒否する。手順 4 の curl では気づけないので、dev サーバーのログに「Blocked cross-origin request」が出ていないかを見る。`allowedDevOrigins` はホスト名だけで、`https://` とポートは付けない。
- portless のように Host ヘッダーで振り分けるプロキシの前には置けない。ts.net のホスト名では振り分けられないので、serve はアプリの dev サーバーのポートへ直に向ける。
- `Serve is not enabled on your tailnet` と有効にするリンクが出たら、ユーザーに開いてもらう。管理画面の設定なので代わりに操作しない。
- Mac が眠ると届かない。見てもらうあいだは電源につないで蓋を開けておくよう伝える。
- 端末の名前と tailnet の名前は、公開するリポジトリや PR に書かない。
