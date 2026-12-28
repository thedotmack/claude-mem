import XCTest
@testable import ClaudeMemMessages
@testable import MessagesObserverKit

final class AppModelTests: XCTestCase {
    @MainActor
    func testFailedUnpickKeepsTheConfirmedChoiceAndBlocksListeningUntilSaved() async throws {
        let suite = "ClaudeMemMessagesTests-" + UUID().uuidString
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let model = AppModel(defaults: defaults)
        let chat = ChatItem(guid: "group-fixture", name: "Fixture", named: true, isGroup: true, service: "iMessage",
                            members: [], messageCount: 1, lastMessageAt: nil, observed: true, focus: "", project: nil)
        model.chats = [chat]
        model.access = .granted
        model.workerReachable = true
        model.launch = CommandLaunch(executable: "/usr/bin/false")
        XCTAssertTrue(model.canListen)
        model.setObserved(chat.guid, false)
        await waitForSave(model)
        XCTAssertTrue(model.chats[0].observed)
        XCTAssertFalse(model.canListen)
        XCTAssertTrue(AppModel(defaults: defaults).pendingOptOuts.contains(chat.guid))
        XCTAssertFalse(model.log.contains { $0.text.contains("Stopped observing") })

        model.launch = CommandLaunch(executable: "/usr/bin/printf", prefix: ["%s\\n", #"{"type":"picked"}"#])
        model.retryOptOuts()
        await waitForSave(model)
        XCTAssertFalse(model.chats[0].observed)
        XCTAssertTrue(model.pendingOptOuts.isEmpty)
        XCTAssertTrue(AppModel(defaults: defaults).pendingOptOuts.isEmpty)
    }

    @MainActor
    func testAChangingProjectAndStatusCountersCannotStartAnOldPhotonListener() throws {
        let suite = "ClaudeMemMessagesTests-" + UUID().uuidString
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        defaults.set("photon", forKey: "messageSource")
        let model = AppModel(defaults: defaults)
        model.launch = CommandLaunch(executable: "/usr/bin/false")
        model.workerReachable = true
        model.photonConfigured = true
        model.connectingPhoton = true
        XCTAssertFalse(model.canListen)
        model.startListening()
        XCTAssertEqual(model.listener, .stopped)
        model.connectingPhoton = false
        XCTAssertTrue(model.canListen)
        model.listener = .starting
        model.handle(.status(observing: 0, sent: 0, skipped: 0))
        XCTAssertEqual(model.listener, .starting)
        model.handle(.started(observing: 0))
        XCTAssertEqual(model.listener, .listening(observing: 0))
        model.handle(.reconnecting)
        model.handle(.status(observing: 0, sent: 1, skipped: 0))
        XCTAssertEqual(model.listener, .starting)
        model.handle(.error(reason: "authorization", message: "Fixture authorization failed"))
        model.handle(.started(observing: 0))
        XCTAssertEqual(model.listener, .failed("Fixture authorization failed"))
        XCTAssertFalse(defaults.bool(forKey: "photonWasListening"))
    }

    @MainActor
    func testPhotonConfirmationAfterStopOrSourceSwitchCannotResumeOnNextLaunch() async throws {
        let choices: [(requested: [MessageSource], quitWhilePending: Bool)] = [
            ([], false), ([.mac], false), ([.mac, .photon], false), ([.mac], true),
        ]
        for (requested, quitWhilePending) in choices {
            let suite = "ClaudeMemMessagesTests-" + UUID().uuidString
            let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
            defer { defaults.removePersistentDomain(forName: suite) }
            defaults.set("photon", forKey: "messageSource")
            defaults.set(true, forKey: "photonWasListening")
            let model = AppModel(defaults: defaults)
            model.workerReachable = true
            model.photonConfigured = true
            // Stay alive on SIGTERM and deliver output after the caller closes stdin.
            let program = #"""
            trap '' TERM
            echo '{"type":"log","message":"fixture ready"}'
            cat >/dev/null
            echo '{"type":"started"}'
            echo '{"type":"status","sent":99}'
            """#
            model.launch = CommandLaunch(executable: "/bin/sh", prefix: ["-c", program])
            model.startListening()
            for _ in 0..<100 where !model.log.contains(where: { $0.text == "fixture ready" }) {
                try await Task.sleep(for: .milliseconds(20))
            }
            XCTAssertTrue(model.log.contains { $0.text == "fixture ready" })
            XCTAssertEqual(model.listener, .starting)
            if requested.isEmpty {
                model.stopListening()
            } else {
                for source in requested {
                    model.selectSource(source)
                    XCTAssertEqual(model.selectedSource, source)
                    XCTAssertEqual(AppModel(defaults: defaults).source, source)
                }
            }
            if quitWhilePending {
                model.shutdown()
                XCTAssertEqual(AppModel(defaults: defaults).source, .mac)
                XCTAssertFalse(defaults.bool(forKey: "photonWasListening"))
                continue
            }
            model.handle(.started(observing: 0))
            model.handle(.status(observing: 1, sent: 99, skipped: 0))
            for _ in 0..<100 where model.listener != .stopped {
                try await Task.sleep(for: .milliseconds(20))
            }
            XCTAssertEqual(model.listener, .stopped)
            XCTAssertEqual(model.source, requested.last ?? .photon)
            XCTAssertEqual(model.sent, 0)
            XCTAssertFalse(defaults.bool(forKey: "photonWasListening"))
        }
    }

    @MainActor
    func testQuittingDuringARefreshKeepsTheHealthyResumeChoiceAndStartsNoNewProcess() async throws {
        let suite = "ClaudeMemMessagesTests-" + UUID().uuidString
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: directory) }
        defaults.set("photon", forKey: "messageSource")
        let model = AppModel(defaults: defaults)
        model.workerReachable = true
        model.photonConfigured = true
        let program = #"""
        case "$4" in
          check)
            touch "$1/checking"
            while [ ! -f "$1/finish" ]; do sleep 0.02; done
            echo '{"type":"photon","configured":true,"lineNumbers":[],"worker":{"reachable":true,"url":"http://fixture"}}'
            ;;
          observe)
            printf x >> "$1/listeners"
            echo '{"type":"started"}'
            cat >/dev/null
            ;;
        esac
        """#
        model.launch = CommandLaunch(executable: "/bin/sh", prefix: ["-c", program, "fixture", directory.path])
        defer { model.shutdown() }
        model.startListening()
        for _ in 0..<100 where model.listener == .starting { try await Task.sleep(for: .milliseconds(20)) }
        XCTAssertTrue(defaults.bool(forKey: "photonWasListening"))
        let checking = directory.appendingPathComponent("checking").path
        let refresh = Task { await model.refreshAll() }
        for _ in 0..<100 where !FileManager.default.fileExists(atPath: checking) { try await Task.sleep(for: .milliseconds(20)) }
        XCTAssertTrue(FileManager.default.fileExists(atPath: checking))
        model.shutdown()
        try Data().write(to: directory.appendingPathComponent("finish"))
        await refresh.value
        model.startListening()
        model.stopListening()
        XCTAssertFalse(model.canListen)
        XCTAssertTrue(defaults.bool(forKey: "photonWasListening"))
        XCTAssertEqual(try String(contentsOf: directory.appendingPathComponent("listeners"), encoding: .utf8), "x")
    }

    @MainActor
    func testOnlyAHealthyPhotonListenerResumesAfterQuitting() async throws {
        for quitWhileHealthy in [false, true] {
            let suite = "ClaudeMemMessagesTests-" + UUID().uuidString
            let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
            defer { defaults.removePersistentDomain(forName: suite) }
            let marker = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            defer { try? FileManager.default.removeItem(at: marker) }
            defaults.set("photon", forKey: "messageSource")
            let model = AppModel(defaults: defaults)
            model.workerReachable = true
            model.photonConfigured = true
            let program = #"""
            echo '{"type":"started"}'
            while [ ! -f "$1" ]; do sleep 0.02; done
            exit 23
            """#
            model.launch = CommandLaunch(executable: "/bin/sh", prefix: ["-c", program, "fixture", marker.path])
            defer { model.shutdown() }
            model.startListening()
            for _ in 0..<100 where model.listener == .starting { try await Task.sleep(for: .milliseconds(20)) }
            XCTAssertTrue(defaults.bool(forKey: "photonWasListening"))
            if quitWhileHealthy {
                model.shutdown()
            }
            try Data().write(to: marker)
            if !quitWhileHealthy {
                for _ in 0..<100 where model.listener == .listening(observing: 0) { try await Task.sleep(for: .milliseconds(20)) }
                if case .failed = model.listener {} else { XCTFail("Expected a failed Photon listener") }
            }
            XCTAssertEqual(defaults.bool(forKey: "photonWasListening"), quitWhileHealthy)
        }
    }

    @MainActor
    func testContactNamesAreSavedAgainWhenForcedAfterTheFileIsGone() async throws {
        let suite = "ClaudeMemMessagesTests-" + UUID().uuidString
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: directory) }
        let model = AppModel(defaults: defaults)
        // Stands in for `imessage mac contacts`: count the calls and keep the book as the file.
        let program = #"""
        printf '%s\n' "$4" >> "$1/calls"
        cat > "$1/contacts.json"
        echo '{"type":"contacts","count":1}'
        """#
        model.launch = CommandLaunch(executable: "/bin/sh", prefix: ["-c", program, "fixture", directory.path])
        model.readAddressBook = { ["+15550000001": "Ana"] }
        let file = directory.appendingPathComponent("contacts.json")
        func calls() -> Int {
            let text = (try? String(contentsOf: directory.appendingPathComponent("calls"), encoding: .utf8)) ?? ""
            return text.split(separator: "\n").filter { $0 == "contacts" }.count
        }

        let first = await model.writeContactNames(force: false, noteIfListening: false)
        XCTAssertTrue(first)
        XCTAssertEqual(calls(), 1)

        // Coming back to the window with the same book starts no process.
        let unchanged = await model.writeContactNames(force: false, noteIfListening: false)
        XCTAssertFalse(unchanged)
        XCTAssertEqual(calls(), 1)

        // The data folder was reset. The digest still matches, but the list
        // opening and the button both save again and restore the file.
        try FileManager.default.removeItem(at: file)
        let restored = await model.writeContactNames(force: true, noteIfListening: false)
        XCTAssertFalse(restored, "The book itself did not change")
        XCTAssertEqual(calls(), 2)
        let saved = try JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: String]
        XCTAssertEqual(saved, ["+15550000001": "Ana"])

        // A changed book is saved without force, and reported as changed.
        model.readAddressBook = { ["+15550000001": "Ana Ruiz"] }
        let edited = await model.writeContactNames(force: false, noteIfListening: false)
        XCTAssertTrue(edited)
        XCTAssertEqual(calls(), 3)
    }

    @MainActor
    func testChatListIsNewestFirstWithUndatedChatsLast() throws {
        let suite = "ClaudeMemMessagesTests-" + UUID().uuidString
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let model = AppModel(defaults: defaults)
        model.chats = [
            chat("older", "Older", at: "2026-11-30T17:00:00Z"),
            chat("undated", "Undated"),
            chat("tied", "Tied", at: "2026-11-30T18:00:00Z", members: ["Ana Ruiz"]),
            chat("newer", "Newer group", group: true, at: "2026-11-30T18:00:00Z"),
        ]
        XCTAssertEqual(model.visibleChats.map(\.guid), ["tied", "newer", "older", "undated"])
        model.search = "ana"
        XCTAssertEqual(model.visibleChats.map(\.guid), ["tied"])
        model.search = ""
        model.filter = .groups
        XCTAssertEqual(model.visibleChats.map(\.guid), ["newer"])
    }

    @MainActor
    func testHidingAChatLeavesItObservedAndRemembersIt() throws {
        let suite = "ClaudeMemMessagesTests-" + UUID().uuidString
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let model = AppModel(defaults: defaults)
        model.chats = [
            chat("work", "Work", observed: true, at: "2026-11-30T18:00:00Z"),
            chat("family", "Family", at: "2026-11-30T17:00:00Z"),
        ]
        model.setHidden("work", true)
        XCTAssertTrue(model.chats[0].observed)
        XCTAssertTrue(model.savingPicks.isEmpty)
        XCTAssertEqual(model.observedCount, 1)
        XCTAssertFalse(model.log.contains { $0.text.contains("Stopped observing") })
        XCTAssertTrue(model.log.contains { $0.text.contains("Still observing") })
        XCTAssertEqual(model.visibleChats.map(\.guid), ["family"])
        model.filter = .observing
        XCTAssertTrue(model.visibleChats.isEmpty)
        model.filter = .all
        model.search = "work"
        XCTAssertTrue(model.visibleChats.isEmpty)
        XCTAssertEqual(model.hiddenMatches, 1)
        model.search = ""
        model.showingHidden = true
        XCTAssertEqual(model.visibleChats.map(\.guid), ["work"])
        XCTAssertTrue(model.visibleChats[0].observed)

        let restored = AppModel(defaults: defaults)
        restored.chats = model.chats
        XCTAssertTrue(restored.isHidden("work"))
        XCTAssertEqual(restored.visibleChats.map(\.guid), ["family"])
        XCTAssertTrue(restored.chats[0].observed)

        restored.showingHidden = true
        restored.setHidden("work", false)
        XCTAssertFalse(restored.showingHidden)
        XCTAssertFalse(restored.isHidden("work"))
        XCTAssertFalse(AppModel(defaults: defaults).isHidden("work"))
        XCTAssertEqual(restored.visibleChats.map(\.guid), ["work", "family"])
    }

    @MainActor
    func testContactsBannerShowsUntilNamesLoadOrEveryChatIsNamed() throws {
        let suite = "ClaudeMemMessagesTests-" + UUID().uuidString
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let model = AppModel(defaults: defaults)
        // The helper names groups and leaves people unnamed, like the real
        // list before Contacts names are loaded.
        model.chats = [chat("group", "AGI IRL", group: true), chat("person", "Phone ending 1234")]
        XCTAssertEqual(model.unnamedChatCount, 1)
        model.contactsAccess = .unknown
        XCTAssertTrue(model.showsContactsBanner)
        model.contactsAccess = .denied
        XCTAssertTrue(model.showsContactsBanner)
        model.contactsAccess = .granted
        XCTAssertFalse(model.showsContactsBanner)
        model.contactsAccess = .unknown
        model.chats = [chat("group", "AGI IRL", group: true)]
        XCTAssertFalse(model.showsContactsBanner)
    }

    @MainActor
    private func chat(_ guid: String, _ name: String, group: Bool = false, observed: Bool = false, at: String? = nil, members: [String] = []) -> ChatItem {
        ChatItem(guid: guid, name: name, named: group, isGroup: group, service: "iMessage",
                 members: members, messageCount: at == nil ? 0 : 1, lastMessageAt: at,
                 observed: observed, focus: "", project: nil)
    }

    @MainActor
    private func waitForSave(_ model: AppModel) async {
        // 10 s (500 x 20 ms): the save spawns a child process, and on a loaded macOS CI runner it
        // outlasted the old 2 s wait (main 730990b6, run 45894467282 attempt 1). A save that never
        // finishes still fails the assert below.
        for _ in 0..<500 where !model.savingPicks.isEmpty {
            try? await Task.sleep(for: .milliseconds(20))
        }
        XCTAssertTrue(model.savingPicks.isEmpty)
    }
}
