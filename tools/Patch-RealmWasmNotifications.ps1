[CmdletBinding()]
param([string]$Core = (Join-Path $PSScriptRoot 'vendor/realm-dotnet/wrappers/realm-core'))

$ErrorActionPreference='Stop'
$utf8=[Text.UTF8Encoding]::new($false)
function Replace-Exact([string]$source, [string]$before, [string]$after) {
    $before=$before.Replace("`r`n","`n")
    $after=$after.Replace("`r`n","`n")
    if ($source.Contains($after)) { return $source }
    if (!$source.Contains($before)) { throw "Realm notification patch anchor missing: $before" }
    return $source.Replace($before,$after)
}

$file=Join-Path $Core 'src/realm/object-store/impl/realm_coordinator.hpp'
$source=[IO.File]::ReadAllText($file).Replace("`r`n","`n")
$source=Replace-Exact $source '    std::unique_ptr<_impl::ExternalCommitHelper> m_notifier;' @'
    std::unique_ptr<_impl::ExternalCommitHelper> m_notifier;
#ifdef __EMSCRIPTEN__
    std::optional<DB::version_type>* m_browser_commit_notification = nullptr;
#endif
'@
[IO.File]::WriteAllText($file,$source,$utf8)

$file=Join-Path $Core 'src/realm/object-store/impl/realm_coordinator.cpp'
$source=[IO.File]::ReadAllText($file).Replace("`r`n","`n")
$source=Replace-Exact $source '#include <realm/util/fifo_helper.hpp>' @'
#include <realm/util/fifo_helper.hpp>
#ifdef __EMSCRIPTEN__
#include <realm/util/scope_exit.hpp>
#endif
'@
$source=Replace-Exact $source @'
    Transaction& tr = Realm::Internal::get_transaction(realm);
    VersionID new_version;
    {
'@ @'
    Transaction& tr = Realm::Internal::get_transaction(realm);
    VersionID new_version;
#ifdef __EMSCRIPTEN__
    auto self = shared_from_this();
    std::optional<DB::version_type> browser_commit_notification;
#endif
    {
'@
$source=Replace-Exact $source @'
        util::CheckedLockGuard l(m_notifier_mutex);
        new_version = tr.commit_and_continue_as_read(commit_to_disk);
'@ @'
        util::CheckedLockGuard l(m_notifier_mutex);
#ifdef __EMSCRIPTEN__
        // The threadless notifier runs inline on commit. Wait until the skip
        // version is installed before notifying, rather than advancing it early.
        auto* previous = m_browser_commit_notification;
        m_browser_commit_notification = &browser_commit_notification;
        auto restore_commit_notifier = util::make_scope_exit([&]() noexcept {
            m_browser_commit_notification = previous;
        });
#endif
        new_version = tr.commit_and_continue_as_read(commit_to_disk);
'@
$source=Replace-Exact $source @'
            m_notifier_skip_version = tr.duplicate();
        }
    }

    if (realm.m_binding_context) {
'@ @'
            m_notifier_skip_version = tr.duplicate();
        }
    }

#ifdef __EMSCRIPTEN__
    if (browser_commit_notification)
        on_commit(*browser_commit_notification);
#endif

    if (realm.m_binding_context) {
'@
$source=Replace-Exact $source @'
void RealmCoordinator::on_commit(DB::version_type)
{
    if (m_notifier) {
'@ @'
void RealmCoordinator::on_commit([[maybe_unused]] DB::version_type version)
{
#ifdef __EMSCRIPTEN__
    if (m_browser_commit_notification) {
        *m_browser_commit_notification = version;
        return;
    }
#endif
    if (m_notifier) {
'@
[IO.File]::WriteAllText($file,$source,$utf8)
