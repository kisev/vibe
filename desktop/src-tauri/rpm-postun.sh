#!/bin/sh
# Vibe's rpm %postun: purge semantics for the app's per-user data.
#
# rpm has no purge, so the equivalent is an explicit opt-in:
#
#     VIBE_PURGE=1 rpm -e vibe        # or: VIBE_PURGE=1 dnf remove vibe
#
# A plain removal keeps everything — only the program files went. The opt-in
# deletes the app-owned roots, the same enumeration the app's own
# `clean-data delete` command resolves, mirrored here because %postun runs
# after the binary is gone:
#
#   <home>/.config/github.com.thewh1teagle.vibe        settings, voice profiles, logs
#   <home>/.local/share/github.com.thewh1teagle.vibe  default models, server cache, yt-dlp
#   /tmp/vibe_temp_* and /tmp/vibe*-updater*           app temp files
#
# The meetings and transcripts (the projects folder, `transcription.projectsPath`
# in app_config.json, default Documents/Vibe) and a custom models folder
# (`models_folder`) are resolved from each user's settings BEFORE anything is
# deleted and kept — by prefix, so a projects folder nested inside an
# app-owned root survives too. deb-postrm.sh carries the same logic, and the
# Rust test `the_maintainer_scripts_mirror_the_same_enumeration` keeps the
# scripts and the app's enumeration from drifting apart.
#
# XDG relocations are not resolved: a user who moved a root via
# XDG_CONFIG_HOME/XDG_DATA_HOME keeps it (the defaults here miss it), which is
# the safe direction.

VIBE_IDENTIFIER="github.com.thewh1teagle.vibe"
VIBE_DOCUMENTS_SUBFOLDER="Vibe"
VIBE_SETTINGS_FILENAME="app_config.json"

# One JSON string setting from a settings file. The app writes app_config.json
# with plain absolute paths for these two keys, so a targeted sed is enough;
# a value with quotes or backslashes stays unresolved, which only ever costs
# an extra kept folder.
vibe_setting() {
    vibe_key=$1
    vibe_file=$2
    [ -f "$vibe_file" ] || return 0
    sed -n 's/.*"'"$vibe_key"'"[[:space:]]*:[[:space:]]*"\([^"\\]*\)".*/\1/p' "$vibe_file" | head -n 1
}

# Delete one app-owned root, keeping everything at or under the exclusions:
# entries to keep inside the root are stashed, the root is removed, and the
# stashed entries are put back — a projects folder nested inside a root
# survives by prefix, exactly like the app's own helper.
vibe_remove_root() {
    vibe_root=$1
    shift
    [ -n "$vibe_root" ] || return 0

    # The root itself is at or under an exclusion: keep it whole.
    for vibe_keep in "$@"; do
        [ -n "$vibe_keep" ] || continue
        case "$vibe_root" in
        "$vibe_keep" | "$vibe_keep"/*) return 0 ;;
        esac
    done

    [ -e "$vibe_root" ] || return 0

    # Stash the excluded subtrees that live inside the root.
    vibe_stash=""
    for vibe_keep in "$@"; do
        [ -n "$vibe_keep" ] || continue
        case "$vibe_keep" in
        "$vibe_root"/*) ;;
        *) continue ;;
        esac
        if [ -z "$vibe_stash" ]; then
            vibe_stash=$(mktemp -d "${TMPDIR:-/tmp}/vibe-purge.XXXXXX") || return 0
        fi
        vibe_rel=${vibe_keep#"$vibe_root"/}
        mkdir -p "$vibe_stash/$(dirname "$vibe_rel")"
        mv "$vibe_keep" "$vibe_stash/$vibe_rel" ||
            echo "vibe postun: could not stash $vibe_keep" >&2
    done

    rm -rf "$vibe_root" || echo "vibe postun: could not remove $vibe_root" >&2

    # Put the kept subtrees back where they were.
    if [ -n "$vibe_stash" ]; then
        mkdir -p "$vibe_root"
        cp -a "$vibe_stash"/. "$vibe_root"/ ||
            echo "vibe postun: could not restore the kept folders under $vibe_root" >&2
        rm -rf "$vibe_stash"
    fi
}

# Purge one user's app data: resolve the exclusions first, then delete.
vibe_purge_home() {
    vibe_home=$1
    [ -d "$vibe_home" ] || return 0
    vibe_config="$vibe_home/.config/$VIBE_IDENTIFIER"
    vibe_data="$vibe_home/.local/share/$VIBE_IDENTIFIER"
    vibe_settings="$vibe_config/$VIBE_SETTINGS_FILENAME"

    vibe_projects=$(vibe_setting projectsPath "$vibe_settings")
    [ -n "$vibe_projects" ] || vibe_projects="$vibe_home/Documents/$VIBE_DOCUMENTS_SUBFOLDER"
    vibe_models=$(vibe_setting models_folder "$vibe_settings")
    # A models folder at the default location (the local-data root itself) is
    # app data, not an exclusion; anything else is kept.
    case "$vibe_models" in
    "$vibe_data" | "") vibe_models="" ;;
    esac

    vibe_remove_root "$vibe_config" "$vibe_projects" "$vibe_models"
    vibe_remove_root "$vibe_data" "$vibe_projects" "$vibe_models"
}

# The app's temp entries: excerpt folders and updater leftovers. The app uses
# the OS temp folder, which is TMPDIR when set and /tmp otherwise.
vibe_purge_temp() {
    for vibe_entry in "${TMPDIR:-/tmp}"/vibe_temp_* "${TMPDIR:-/tmp}"/vibe*-updater*; do
        [ -e "$vibe_entry" ] || continue
        rm -rf "$vibe_entry" || echo "vibe postun: could not remove $vibe_entry" >&2
    done
}

# Purge every human user's data, not just whoever ran the package command.
vibe_purge_all() {
    vibe_users=$(getent passwd 2>/dev/null |
        awk -F: '$3 >= 1000 && $3 < 65534 && $6 != "" {print $6}' | sort -u)
    if [ -n "$vibe_users" ]; then
        printf '%s\n' "$vibe_users" |
            while IFS= read -r vibe_home; do
                vibe_purge_home "$vibe_home"
            done
    else
        # No getent (an exotic minimal system): the invoking user's own home.
        vibe_purge_home "${HOME:-/root}"
    fi
    vibe_purge_temp
}

# rpm calls %postun with $1 = the number of package instances remaining after
# the operation: 0 is a full removal, anything else is an upgrade. Only a full
# removal with the explicit opt-in touches data. Failures above already went
# to stderr — a purge problem must never fail the package operation itself.
if [ "${VIBE_PURGE_SCRIPT:-}" != "sourced" ]; then
    if [ "${1:-1}" -eq 0 ] && [ "${VIBE_PURGE:-0}" = "1" ]; then
        vibe_purge_all
    fi
    exit 0
fi
