#!/bin/sh
# Enforce the @Runtime and @Unstable layout of the package in the current directory. Prints offending lines.
# Runtime roots are src/@Runtime and src/@Unstable/@Runtime.
#   1. Only <root>/Node may import node:*; only <root>/Cloudflare may import cloudflare:*.
#   2. Portable code never references @Runtime or any package's Runtime/* subpath (or its lowercase alias: node, browser, cloudflare).
#   3. A runtime's adapters never import another runtime's adapters, in this package or another.
#   4. Stable code never imports src/@Unstable or any package's Unstable subpath.
fail=0
hit() { if rg -n "$@"; then fail=1; fi; }
[ -d src ] || { echo "check-runtime: run from a package directory" >&2; exit 2; }
runtimes="--glob !src/@Runtime/** --glob !src/@Unstable/@Runtime/**"
hit "['\"]node:[a-z]" src --glob '!src/@Runtime/Node/**' --glob '!src/@Unstable/@Runtime/Node/**'
hit "['\"]cloudflare:[a-z]" src --glob '!src/@Runtime/Cloudflare/**' --glob '!src/@Unstable/@Runtime/Cloudflare/**'
hit "@Runtime/" src $runtimes
hit -P "^(?!\\s*(\\*|//)).*['\"]@d4ario0/[a-z]+/((Unstable/)?Runtime/|(unstable/)?(node|browser|cloudflare)['\"])" src $runtimes
names=$(for d in src/@Runtime/*/ src/@Unstable/@Runtime/*/; do [ -d "$d" ] && basename "$d"; done | sort -u)
for dir in src/@Runtime/*/ src/@Unstable/@Runtime/*/; do
  [ -d "$dir" ] || continue
  self=$(basename "$dir")
  for name in $names; do
    [ "$name" = "$self" ] && continue
    lower=$(echo "$name" | tr '[:upper:]' '[:lower:]')
    hit "@Runtime/$name|/Runtime/$name|\\.\\./$name/|@d4ario0/[a-z]+/(unstable/)?$lower['\"]" "$dir"
  done
done
hit -P "^(?!\\s*(\\*|//)).*['\"]((\\.{1,2}/)+@Unstable/|@d4ario0/[a-z]+/[Uu]nstable)" src --glob '!src/@Unstable/**'
exit $fail
