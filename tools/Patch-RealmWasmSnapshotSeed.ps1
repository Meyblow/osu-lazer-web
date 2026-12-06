[CmdletBinding()]
param([string]$Core = (Join-Path $PSScriptRoot 'vendor/realm-dotnet/wrappers/realm-core'))
$ErrorActionPreference='Stop'
$utf8=[Text.UTF8Encoding]::new($false)
function Patch([string]$name,[string]$before,[string]$after) {
    $file=Join-Path $Core "src/realm/$name"
    $source=[IO.File]::ReadAllText($file).Replace("`r`n","`n")
    $before=$before.Replace("`r`n","`n")
    $after=$after.Replace("`r`n","`n")
    if ($source.Contains($after)) {return}
    if (!$source.Contains($before)) {throw "Realm snapshot patch anchor missing in $name"}
    [IO.File]::WriteAllText($file,$source.Replace($before,$after),$utf8)
}
Patch 'alloc_slab.hpp' '    void init_in_memory_buffer();' @'
    void init_in_memory_buffer();
#ifdef __EMSCRIPTEN__
    ref_type seed_in_memory_from_browser_snapshot(std::string_view path);
#endif
'@
Patch 'alloc_slab.cpp' 'char* SlabAlloc::translate_memory_pos(ref_type ref) const noexcept' @'
#ifdef __EMSCRIPTEN__
ref_type SlabAlloc::seed_in_memory_from_browser_snapshot(std::string_view path)
{
    REALM_ASSERT(m_attach_mode == attach_Heap);
    REALM_ASSERT(m_virtual_file_buffer.size() == 1);
    util::File file(path, util::File::mode_Read);
    const auto length = file.get_size();
    if (length < sizeof(Header) + sizeof(StreamingFooter) ||
        length > m_virtual_file_buffer.front().size)
        throw std::runtime_error("Realm browser snapshot is outside the initial heap segment");
    const auto size = static_cast<size_t>(length);
    auto* data = m_virtual_file_buffer.front().addr;
    if (file.read(0, data, size) != size)
        throw std::runtime_error("Incomplete Realm browser snapshot");
    auto top_ref = validate_header(data, size, std::string(path));
    if (top_ref == 0)
        throw std::runtime_error("Realm browser snapshot has no root");
    Array top(*this);
    top.init_from_ref(top_ref);
    const auto logical_size = Group::get_logical_file_size(top);
    if (logical_size < sizeof(Header) || logical_size > size)
        throw std::runtime_error("Invalid browser snapshot logical size");
    m_virtual_file_size = logical_size;
    m_baseline = logical_size;
    return top_ref;
}
#endif

char* SlabAlloc::translate_memory_pos(ref_type ref) const noexcept
'@
Patch 'db.hpp' '    void open(Replication& repl, const DBOptions& options = DBOptions()) REQUIRES(!m_mutex);' @'
    void open(Replication& repl, const DBOptions& options = DBOptions(),
              std::string_view browser_snapshot = {}) REQUIRES(!m_mutex);
'@
Patch 'db.cpp' 'void DB::open(Replication& repl, const DBOptions& options)' @'
void DB::open(Replication& repl, const DBOptions& options, [[maybe_unused]] std::string_view browser_snapshot)
'@
Patch 'db.cpp' @'
    auto target_file_format_version = uint_fast8_t(Group::get_target_file_format_version_for_session(0, hist_type));
    info->file_format_version = target_file_format_version;
    info->number_of_versions = 1;
    info->latest_version_number = 1;
    info->init_versioning(0, m_alloc.get_baseline(), 1);
'@ @'
    auto target_file_format_version = uint_fast8_t(Group::get_target_file_format_version_for_session(0, hist_type));
    ref_type top_ref = 0;
    version_type initial_version = 1;
#ifdef __EMSCRIPTEN__
    if (!browser_snapshot.empty()) {
        top_ref = m_alloc.seed_in_memory_from_browser_snapshot(browser_snapshot);
        if (m_alloc.get_committed_file_format_version() != target_file_format_version)
            throw std::runtime_error("Incompatible Realm browser snapshot file format");
        Array top(m_alloc);
        top.init_from_ref(top_ref);
        int stored_history_type = 0, stored_history_schema = 0;
        Group::get_version_and_history_info(top, initial_version, stored_history_type, stored_history_schema);
        if (stored_history_type != Replication::hist_None &&
            (stored_history_type != hist_type || stored_history_schema != repl.get_history_schema_version()))
            throw std::runtime_error("Incompatible Realm browser snapshot history");
        m_alloc.init_mapping_management(initial_version);
    }
#endif
    info->file_format_version = target_file_format_version;
    info->number_of_versions = 1;
    info->latest_version_number = initial_version;
    info->init_versioning(top_ref, m_alloc.get_baseline(), initial_version);
'@
Patch 'db.cpp' @'
    DBRef db = create(std::move(repl), options);
    db->m_db_path = in_memory_path;
'@ @'
#ifdef __EMSCRIPTEN__
    const std::string snapshot = in_memory_path + ".wasm-snapshot";
    DBRef db = std::make_shared<DB>(Private(), options);
    db->m_history = std::move(repl);
    db->open(*db->m_history, options, !in_memory_path.empty() && util::File::exists(snapshot) ? snapshot : std::string());
#else
    DBRef db = create(std::move(repl), options);
#endif
    db->m_db_path = in_memory_path;
'@
