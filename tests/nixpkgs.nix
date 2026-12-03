let
  # Keep the integration fixture on the same Nixpkgs revision as the dev shell.
  lock = builtins.fromJSON (builtins.readFile ../devenv.lock);
  nixpkgs = lock.nodes.${lock.nodes.root.inputs.nixpkgs}.locked;
in
import (builtins.fetchTree {
  type = "github";
  inherit (nixpkgs)
    owner
    repo
    rev
    narHash
    ;
}) { }
