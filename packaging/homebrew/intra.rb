cask "intra" do
  arch arm: "arm64", intel: "x64"

  version "0.1.0"
  sha256 arm: "REPLACE_WITH_ARM64_DMG_SHA256",
         intel: "REPLACE_WITH_X64_DMG_SHA256"

  url "https://github.com/Jasper-Jiang01/Intra/releases/download/v#{version}/Intra-#{version}-#{arch}.dmg"
  name "Intra"
  desc "Zero-trust browser runtime and access control plane for AI agents"
  homepage "https://github.com/Jasper-Jiang01/Intra"

  depends_on macos: ">= :ventura"

  app "Intra.app"

  zap trash: [
    "~/Library/Application Support/@intra/browser",
    "~/Library/Application Support/Intra",
    "~/Library/Preferences/dev.intra.browser.plist",
    "~/Library/Saved Application State/dev.intra.browser.savedState",
  ]
end
