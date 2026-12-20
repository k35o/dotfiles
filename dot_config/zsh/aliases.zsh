alias ds='mise self-update --yes && claude update && chezmoi update --apply && mise install && mise prune --tools --yes && { ! colima status &>/dev/null || colima update; }'

mise-activate() {
  eval "$(MISE_OFFLINE=1 mise activate zsh)"
}

fnox-activate() {
  eval "$(fnox activate zsh)"
}

# トークンをシェルに常駐させず、CLI を実行するときだけそのサービスの分を渡す
cf() { fnox exec -P cloudflare -- command cf "$@"; }
vercel() { fnox exec -P vercel -- command vercel "$@"; }
turso() { fnox exec -P turso -- command turso "$@"; }
