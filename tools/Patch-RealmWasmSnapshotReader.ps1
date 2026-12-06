[CmdletBinding()]
param([string]$Core = (Join-Path $PSScriptRoot 'vendor/realm-dotnet/wrappers/realm-core'))
$ErrorActionPreference='Stop'
$file=Join-Path $Core 'src/realm/object-store/impl/realm_coordinator.cpp'
$utf8=[Text.UTF8Encoding]::new($false)
$source=[IO.File]::ReadAllText($file).Replace("`r`n","`n")
$anchor='        std::unique_ptr<Replication> history;'
$implementation=@'
#ifdef __EMSCRIPTEN__
        // Browser snapshots are ordinary compact realm bytes. When verifying them,
        // use the immutable heap-buffer backend rather than a fixed-address mmap.
        constexpr std::string_view suffix = ".wasm-snapshot";
        const std::string_view path = m_config.path;
        if (m_config.immutable() && path.size() >= suffix.size() &&
            path.substr(path.size() - suffix.size()) == suffix) {
            util::File file(path, util::File::mode_Read);
            const auto length = file.get_size();
            if (length < 24 || length > 64 * 1024 * 1024)
                throw std::runtime_error("Realm browser snapshot is outside the supported size");
            const auto size = static_cast<size_t>(length);
            auto data = std::make_unique<char[]>(size);
            if (file.read(0, data.get(), size) != size)
                throw std::runtime_error("Incomplete Realm browser snapshot");
            m_db = DB::create(BinaryData(data.get(), size), true);
            data.release();
            return true;
        }
#endif
'@
$implementation=$implementation.Replace("`r`n","`n")
if (!$source.Contains($implementation)) {
    if (!$source.Contains($anchor)) {throw 'Realm immutable-snapshot anchor missing'}
    [IO.File]::WriteAllText($file,$source.Replace($anchor,$implementation+"`n"+$anchor),$utf8)
}
