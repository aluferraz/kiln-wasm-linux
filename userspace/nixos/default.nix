{ nixpkgs, revision, trim ? true }:
let
  system = import (nixpkgs + "/nixos") {
    system = "aarch64-linux";
    configuration = { modulesPath, pkgs, lib, ... }: {
      imports = [ (modulesPath + "/profiles/minimal.nix") ] ++ lib.optional trim {
        # Static devices, one root shell and no user session manager.
        services.udev.enable = false;
        services.logind.enable = false;
        services.nscd.enable = false;
        system.nssModules = lib.mkForce [];
        services.dbus.enable = lib.mkForce false;
        systemd.services.linger-users.enable = false;
        systemd.services.systemd-udevd.enable = false;
        systemd.sockets.systemd-udevd-control.enable = false;
        systemd.sockets.systemd-udevd-kernel.enable = false;
        systemd.sockets.systemd-udevd-varlink.enable = false;
        fonts.fontconfig.enable = false;
      };
      boot.isContainer = true;
      system.stateVersion = "26.11";
      networking = {
        hostName = "kiln";
        useDHCP = false;
        useHostResolvConf = false;
        resolvconf.enable = false;
        useNetworkd = false;
        firewall.enable = false;
      };
      systemd.network.enable = false;
      services.resolved.enable = false;
      services.timesyncd.enable = false;
      nix.enable = false;
      system.switch.enable = false;
      services.userborn.enable = true;
      # The VM starts with an ephemeral /etc. Copy the symlink tree from
      # the generated NixOS etc output without pulling Perl into the image.
      system.activationScripts.etc = lib.mkForce (lib.stringAfter [ "specialfs" ] ''
        cp -RP --no-preserve=mode "$systemConfig/etc/." /etc/
        rm -f /etc/mtab.{uid,gid,mode}
        ln -sfn "$systemConfig/etc" /etc/static
      '');
      system.disableInstallerTools = true;
      system.nixos.versionSuffix = ".${builtins.substring 0 12 revision}";
      system.nixos.revision = revision;
      security.sudo.enable = false;
      # The external kernel supplies the devices and has no loadable
      # modules. It also does not provide the host sysctl interface.
      systemd.services.systemd-sysctl.enable = false;
      systemd.services.systemd-modules-load.enable = false;
      systemd.services.kmod-static-nodes.enable = false;
      systemd.oomd.enable = false;
      systemd.services.network-setup.enable = false;
      systemd.services.network-local-commands.enable = false;
      programs.bash.completion.enable = false;
      environment.systemPackages = lib.mkForce (with pkgs; [
        hello bashInteractive coreutils gawk gnugrep gnused findutils
        procps util-linux iproute2 systemd
      ]);
      systemd.services."serial-getty@hvc0".enable = false;
      systemd.services."getty@hvc0".enable = false;
      systemd.services.console-getty.enable = false;
      systemd.services.kiln-console = {
        description = "Kiln local VM console";
        wantedBy = [ "multi-user.target" ];
        after = [ "systemd-user-sessions.service" ];
        environment = {
          PS1 = "kiln# ";
          TERM = "xterm";
          PATH = lib.mkForce "${lib.optionalString trim "/nix/store/.kiln-bin:"}/run/current-system/sw/bin:/run/current-system/sw/sbin:/run/wrappers/bin:/bin:/usr/bin:/run";
        };
        serviceConfig = {
          ExecStart = "/run/busybox sh -i";
          StandardInput = "tty-force";
          StandardOutput = "tty";
          StandardError = "tty";
          TTYPath = "/dev/hvc0";
          Restart = "always";
        };
      };
    };
  };
in system.config.system.build.toplevel
