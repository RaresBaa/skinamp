{
  description = "Skinamp: a skinnable media player (WMP, Winamp, VLC and K-Jöfol skins)";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

  outputs = { self, nixpkgs }:
    let
      systems = [ "x86_64-linux" "aarch64-linux" ];
      forAllSystems = f: nixpkgs.lib.genAttrs systems (system: f nixpkgs.legacyPackages.${system});
    in
    {
      packages = forAllSystems (pkgs:
        let
          inherit (pkgs) lib;
          packageJson = lib.importJSON ./package.json;
        in
        {
          default = self.packages.${pkgs.stdenv.hostPlatform.system}.skinamp;

          skinamp = pkgs.buildNpmPackage {
            pname = "skinamp";
            inherit (packageJson) version;

            # Only what the build needs (test-skins/ and samples/ stay out of the store).
            src = lib.fileset.toSource {
              root = ./.;
              fileset = lib.fileset.unions [
                ./package.json
                ./package-lock.json
                ./build
                ./scripts
                ./src
              ];
            };

            # Dependencies come straight from package-lock.json, so there is no hash to update.
            npmDeps = pkgs.importNpmLock {
              package = packageJson;
              packageLock = lib.importJSON ./package-lock.json;
            };
            npmConfigHook = pkgs.importNpmLock.npmConfigHook;

            # Electron and ffmpeg come from nixpkgs; their npm packages' downloads are skipped.
            npmFlags = [ "--ignore-scripts" ];
            env.ELECTRON_SKIP_BINARY_DOWNLOAD = "1";

            nativeBuildInputs = [ pkgs.makeWrapper pkgs.copyDesktopItems ];

            buildPhase = ''
              runHook preBuild
              node scripts/build.mjs
              runHook postBuild
            '';

            installPhase = ''
              runHook preInstall
              npm prune --omit=dev --ignore-scripts --no-audit --no-fund
              mkdir -p $out/lib/skinamp
              cp -r dist package.json node_modules $out/lib/skinamp/
              rm -rf $out/lib/skinamp/dist/tests
              makeWrapper ${lib.getExe pkgs.electron} $out/bin/skinamp \
                --add-flags $out/lib/skinamp \
                --set SKINAMP_FFMPEG ${lib.getExe pkgs.ffmpeg}
              for n in 16 24 32 48 64 128 256 512; do
                install -Dm644 build/icons/''${n}x''${n}.png $out/share/icons/hicolor/''${n}x''${n}/apps/skinamp.png
              done
              install -Dm644 build/icon.svg $out/share/icons/hicolor/scalable/apps/skinamp.svg
              runHook postInstall
            '';

            desktopItems = [
              (pkgs.makeDesktopItem {
                name = "skinamp";
                exec = "skinamp %U";
                icon = "skinamp";
                desktopName = "Skinamp";
                genericName = "Media Player";
                comment = packageJson.description;
                categories = [ "AudioVideo" "Audio" "Video" "Player" ];
                mimeTypes = [
                  "audio/mpeg" "audio/flac" "audio/ogg" "audio/x-wav" "audio/mp4" "audio/x-ms-wma"
                  "video/mp4" "video/webm" "video/x-matroska" "video/x-msvideo" "video/x-ms-wmv"
                  "audio/x-mpegurl" "audio/x-scpls" "application/xspf+xml"
                ];
              })
            ];

            meta = {
              description = packageJson.description;
              homepage = packageJson.homepage;
              license = lib.licenses.gpl3Only;
              mainProgram = "skinamp";
              platforms = systems;
            };
          };
        });

      apps = forAllSystems (pkgs: {
        default = {
          type = "app";
          program = "${self.packages.${pkgs.stdenv.hostPlatform.system}.skinamp}/bin/skinamp";
        };
      });

      # `nix develop`: node plus nixpkgs' Electron (the npm one's binary doesn't run on NixOS).
      # Its `electron` is nixpkgs' wrapper (bin/electron), not the bare binary: the wrapper sets
      # CHROME_DEVEL_SANDBOX, without which Chromium dies with SIGILL at startup (it finds the
      # non-setuid chrome-sandbox next to the binary), and the GTK schema paths.
      devShells = forAllSystems (pkgs:
        let
          electronDist = pkgs.runCommand "electron-dist-wrapped" { } ''
            mkdir -p $out
            ln -s ${pkgs.electron}/libexec/electron/* $out/
            rm $out/electron
            ln -s ${pkgs.electron}/bin/electron $out/electron
          '';
        in
        {
          default = pkgs.mkShell {
            # xvfb-run: the skin sweep and harnesses run in a virtual display (tests/sweep/FINDINGS.md).
            # xdotool: real X input (XTEST) in that display (tests/sweep/tools/xclick.sh).
            packages = [ pkgs.nodejs pkgs.ffmpeg ] ++ pkgs.lib.optionals pkgs.stdenv.hostPlatform.isLinux [ pkgs.xvfb-run pkgs.xdotool ];
            ELECTRON_SKIP_BINARY_DOWNLOAD = "1";
            ELECTRON_OVERRIDE_DIST_PATH = "${electronDist}";
            SKINAMP_FFMPEG = "${pkgs.ffmpeg}/bin/ffmpeg";
          };
        });
    };
}
