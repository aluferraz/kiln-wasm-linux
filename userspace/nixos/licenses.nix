# Nix store metadata doesn't include license declarations. Look up the
# package attributes in the very same nixpkgs used to build the system.
{ nixpkgs, pathFile }:
let
  pkgs = import nixpkgs { system = "aarch64-linux"; config = {}; overlays = []; };
  inherit (pkgs) lib;
  paths = builtins.attrNames (builtins.fromJSON (builtins.readFile pathFile));
  names = builtins.map (p: (builtins.parseDrvName (builtins.substring 44 (-1) p)).name) paths;
  # Some attributes have a different name from the installed derivation.
  candidates = lib.unique (names ++ [
    "bashInteractive" "db48" "db53" "dejavu_fonts" "gcc-unwrapped" "getent"
    "glibcLocales" "gmp" "linuxHeaders" "pam" "cacert" "systemdMinimal"
    "systemdLibs" "util-linuxMinimal" "publicsuffix-list" "json_c" "libcap_ng"
    "bashNonInteractive" "makeInitrdNGTool" "dejavu_fonts.minimal"
    "pkgsStatic.linuxHeaders"
  ]);
  dependencies = lib.listToAttrs (map (p: lib.nameValuePair p.pname p)
    (builtins.filter (p: lib.hasPrefix "c-" (p.pname or "")) pkgs.dbus-broker.buildInputs));
  metadata = attr:
    let
      p = dependencies.${attr} or (lib.attrByPath (lib.splitString "." attr) null pkgs);
      license = l:
        if builtins.isString l then l
        else if l ? operator then "(${lib.concatMapStringsSep " ${l.operator} " license l.licenses})"
        else l.spdxId or l.shortName;
    in lib.optional (lib.isDerivation p && p.meta ? license) {
      inherit attr;
      inherit (p) name;
      licenses = map license (lib.toList p.meta.license);
      outputs = map (o: p.${o}.outPath) p.outputs;
    };
in lib.concatMap metadata candidates
