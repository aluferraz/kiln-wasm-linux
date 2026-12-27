# Sourced before /etc can be overlaid. Only guest destinations cross into bootargs.
kiln_mounts() {
  local root="$1" opt spec tag mode dest target part
  for opt in $(cat /proc/cmdline); do
    case "$opt" in kiln.mount=*) ;; *) continue ;; esac
    spec=${opt#*=}
    tag=${spec%%,*}
    spec=${spec#*,}
    mode=${spec%%,*}
    case "$mode" in ro|rw) ;; *) return 1 ;; esac
    dest=$(printf '%s' "${spec#*,}" | base64 -d) || return 1
    target=$root
    while [ -n "$dest" ]; do
      dest=${dest#/}
      part=${dest%%/*}
      case "$part" in ''|.|..) return 1 ;; esac
      target=$target/$part
      [ ! -L "$target" ] || return 1
      [ -d "$target" ] || mkdir "$target" || return 1
      dest=${dest#"$part"}
    done
    mount -t virtiofs -o "$mode,nodev,nosuid" "$tag" "$target" || return 1
    echo "KILN_MOUNT_READY $tag"
  done
  return 0
}
