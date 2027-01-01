# Points Artifacts.toml at a published version of @kvaderjs/ui, whose code the package shows:
#
#   julia packages/notebook-jl/update_artifact.jl 0.1.0
using Downloads: download
using SHA: sha256
using Tar: tree_hash
using p7zip_jll: p7zip

url = "https://registry.npmjs.org/@kvaderjs/ui/-/ui-$(only(ARGS)).tgz"
tarball = download(url)
tree = open(tree_hash, `$(p7zip()) x $tarball -tgzip -so`)
write(
    joinpath(@__DIR__, "Artifacts.toml"), """
    # The viewer's code, from npm. Written by update_artifact.jl.
    [kvader_ui]
    git-tree-sha1 = "$tree"

        [[kvader_ui.download]]
        sha256 = "$(bytes2hex(open(sha256, tarball)))"
        url = "$url"
    """
)
