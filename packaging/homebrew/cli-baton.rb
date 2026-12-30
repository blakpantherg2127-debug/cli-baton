# Homebrew formula for cli-baton (the command; the Windows app is Windows-only). Submitted nowhere:
# docs/RELEASING.md says when and how. url and sha256 are the release tag's source archive; until a release
# exists the sha256 is zeros.
class CliBaton < Formula
  desc "Hands a coding agent's task to another agent when it hits its usage limit"
  homepage "https://github.com/blakpantherg2127-debug/cli-baton"
  url "https://github.com/blakpantherg2127-debug/cli-baton/archive/refs/tags/v0.2.0.tar.gz"
  sha256 "0000000000000000000000000000000000000000000000000000000000000000"
  license "MIT"

  depends_on "node"

  def install
    cd "packages/core" do
      system "npm", "install", *std_npm_args
    end
    bin.install_symlink libexec.glob("bin/*")
  end

  test do
    assert_match version.to_s, shell_output("#{bin}/cli-baton --version")
  end
end
