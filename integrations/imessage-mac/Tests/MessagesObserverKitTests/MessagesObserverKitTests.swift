import Foundation
import XCTest
@testable import MessagesObserverKit

final class CommandEventTests: XCTestCase {
    func testReadsTheChatList() throws {
        let line = #"{"at":"2026-11-25T23:30:50.506Z","type":"chats","defaultFocus":"plans","chats":[{"guid":"iMessage;+;chat1","name":"Tahoe trip","named":true,"isGroup":true,"service":"iMessage","members":["Ana","ben@example.com"],"messageCount":1,"lastMessageAt":"2026-11-25T22:30:50.257Z","observed":true,"focus":"cabin money","project":null}]}"#
        guard case let .chats(focus, chats)? = CommandEvent.parse(Data(line.utf8)) else { return XCTFail("not a chats line") }
        XCTAssertEqual(focus, "plans")
        XCTAssertEqual(chats.count, 1)
        XCTAssertEqual(chats[0].name, "Tahoe trip")
        XCTAssertTrue(chats[0].observed)
        XCTAssertNil(chats[0].project)
        XCTAssertNotNil(chats[0].lastMessageDate)
    }

    func testReadsCheckStatusAndErrors() {
        let check = #"{"type":"check","messages":{"ok":false,"path":"/Users/a/Library/Messages/chat.db","reason":"no-permission","detail":"EPERM"},"worker":{"reachable":true,"url":"http://127.0.0.1:37700"},"dataDir":"/Users/a/.claude-mem"}"#
        guard case let .check(messages, worker, dataDir)? = CommandEvent.parse(Data(check.utf8)) else { return XCTFail("not a check line") }
        XCTAssertFalse(messages.ok)
        XCTAssertEqual(messages.reason, "no-permission")
        XCTAssertTrue(worker.reachable)
        XCTAssertEqual(dataDir, "/Users/a/.claude-mem")
        XCTAssertEqual(CommandEvent.parse(Data(#"{"type":"status","observing":2,"sent":5,"skipped":1}"#.utf8)), .status(observing: 2, sent: 5, skipped: 1))
        XCTAssertEqual(CommandEvent.parse(Data(#"{"type":"error","reason":"no-permission","message":"x"}"#.utf8)), .error(reason: "no-permission", message: "x"))
        XCTAssertEqual(CommandEvent.parse(Data(#"{"type":"stopped"}"#.utf8)), .stopped)
        XCTAssertNil(CommandEvent.parse(Data("npm warn exec The following package was not found".utf8)))
    }

    func testPhotonEventsAndSourceCommands() {
        let line = #"{"type":"photon","configured":true,"lineNumbers":["Fixture"],"worker":{"reachable":true,"url":"http://127.0.0.1:37777"}}"#
        guard case let .photon(configured, numbers, worker)? = CommandEvent.parse(Data(line.utf8)) else {
            return XCTFail("Expected Photon setup status")
        }
        XCTAssertTrue(configured)
        XCTAssertEqual(numbers, ["Fixture"])
        XCTAssertTrue(worker.reachable)
        XCTAssertEqual(MessageSource.mac.command("check"), ["imessage", "mac", "check", "--json"])
        XCTAssertEqual(MessageSource.photon.command("observe"), ["imessage", "photon", "observe", "--json"])
    }

    func testSkipsLinesThatAreNotEvents() {
        let output = "npm notice\n{\"type\":\"started\",\"observing\":1}\n\n{\"type\":\"stopped\"}\n"
        XCTAssertEqual(CommandEvent.parseAll(Data(output.utf8)), [.started(observing: 1), .stopped])
    }

    func testLineBufferJoinsSplitWrites() {
        var buffer = LineBuffer()
        XCTAssertEqual(buffer.append(Data("{\"type\":".utf8)), [])
        XCTAssertEqual(buffer.append(Data("\"stopped\"}\n{\"a\"".utf8)), [Data("{\"type\":\"stopped\"}".utf8)])
        XCTAssertEqual(buffer.finish(), Data("{\"a\"".utf8))
        XCTAssertNil(buffer.finish())
    }
}

final class CommandRunnerTests: XCTestCase {
    func testRunThrowsWhenTheExecutableCannotBeLaunched() async {
        let executable = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString).path
        let runner = CommandRunner(launch: CommandLaunch(executable: executable))
        do {
            _ = try await runner.run([])
            XCTFail("An unavailable executable must fail to launch")
        } catch {
            // Launch failures must throw without waiting for an exit notification.
        }
    }

    func testRunsAndStreamsJsonLines() async throws {
        let launch = CommandLaunch(executable: "/bin/sh", prefix: ["-c"])
        let runner = CommandRunner(launch: launch)
        let result = try await runner.run(["cat; echo '{\"type\":\"stopped\"}'"], input: Data("{\"type\":\"started\",\"observing\":3}\n".utf8))
        XCTAssertEqual(result.status, 0)
        XCTAssertEqual(result.events, [.started(observing: 3), .stopped])

        let got = expectation(description: "events and exit")
        let events = EventBox()
        let running = try runner.stream(
            ["printf '{\"type\":\"started\",\"observing\":1}\\n'; cat >/dev/null; printf '{\"type\":\"stopped\"}\\n'"],
            onEvent: { events.add($0) },
            onStderr: { _ in },
            onExit: { _ in got.fulfill() }
        )
        try await Task.sleep(nanoseconds: 300_000_000)
        running.stop()
        await fulfillment(of: [got], timeout: 5)
        try await Task.sleep(nanoseconds: 100_000_000)
        XCTAssertEqual(events.all.first, .started(observing: 1))
    }
}

final class FullDiskAccessTests: XCTestCase {
    func testReadsAnSQLiteHeaderAndSpotsAMissingDatabase() throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let db = folder.appendingPathComponent("chat.db")
        XCTAssertEqual(FullDiskAccess.check(database: db), .noDatabase)
        try Data("SQLite format 3\u{0}rest".utf8).write(to: db)
        XCTAssertEqual(FullDiskAccess.check(database: db), .granted)
        try Data("nope".utf8).write(to: db)
        XCTAssertEqual(FullDiskAccess.check(database: db), .denied)
    }
}

final class ContactNamesTests: XCTestCase {
    func testDisplayName() {
        XCTAssertEqual(ContactNames.displayName(given: "Ana", family: "Ruiz", nickname: "", organization: ""), "Ana Ruiz")
        XCTAssertEqual(ContactNames.displayName(given: "", family: "", nickname: "Benji", organization: "Acme"), "Benji")
        XCTAssertEqual(ContactNames.displayName(given: "", family: "", nickname: "", organization: "Acme"), "Acme")
        XCTAssertNil(ContactNames.displayName(given: "", family: "", nickname: " ", organization: ""))
    }

    func testARefusalIsNotAskedAgain() {
        XCTAssertEqual(ContactNames.step(.authorized), .read)
        XCTAssertEqual(ContactNames.step(.notDetermined), .ask)
        XCTAssertEqual(ContactNames.step(.denied), .skip)
        XCTAssertEqual(ContactNames.step(.restricted), .skip)
        XCTAssertTrue(ContactNames.settingsURL.absoluteString.contains("Privacy_Contacts"))
    }

    func testDigestIgnoresKeyOrder() {
        let book = ["+15551230001": "Ana", "bo@example.com": "Bo"]
        let reversed = ["bo@example.com": "Bo", "+15551230001": "Ana"]
        XCTAssertEqual(ContactNames.digest(book), ContactNames.digest(reversed))
        XCTAssertNotEqual(ContactNames.digest(book), ContactNames.digest(["+15551230001": "Ann", "bo@example.com": "Bo"]))
        XCTAssertEqual(ContactNames.digest(book).count, 64)
    }
}

final class ChatActivityLabelTests: XCTestCase {
    func testTodayIsAClockTimeAndOlderDaysStayDistinct() {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "America/Los_Angeles")!
        let locale = Locale(identifier: "en_US")
        func at(_ day: Int, _ hour: Int, _ minute: Int) -> Date {
            calendar.date(from: DateComponents(year: 2026, month: 11, day: day, hour: hour, minute: minute))!
        }
        let now = at(30, 18, 0)
        func label(_ date: Date) -> String {
            ChatActivityLabel.text(for: date, now: now, calendar: calendar, locale: locale)
                .replacingOccurrences(of: "\u{202F}", with: " ")
                .replacingOccurrences(of: "\u{00A0}", with: " ")
        }
        // Short time follows the Mac's 12-hour or 24-hour setting.
        let today = label(at(30, 15, 41))
        XCTAssertTrue(today == "3:41 PM" || today == "15:41", today)
        XCTAssertEqual(label(at(29, 9, 0)), "Yesterday")
        XCTAssertEqual(label(at(27, 12, 0)), "Fri")
        XCTAssertEqual(label(at(20, 12, 0)), "Nov 20")
    }
}

final class ChatNamesTests: XCTestCase {
    func testInitialsComeFromFirstAndLastWords() {
        XCTAssertEqual(ChatNames.initials(for: "Ana Ruiz"), "AR")
        XCTAssertEqual(ChatNames.initials(for: "Ana"), "A")
        XCTAssertEqual(ChatNames.initials(for: "AGI IRL"), "AI")
        XCTAssertEqual(ChatNames.initials(for: "  ana   ruiz "), "AR")
    }

    func testPlaceholdersGetNoInitials() {
        XCTAssertNil(ChatNames.initials(for: "Phone ending 1234"))
        XCTAssertNil(ChatNames.initials(for: "ana@example.com"))
        XCTAssertNil(ChatNames.initials(for: "+1 (415) 555-0134"))
        XCTAssertNil(ChatNames.initials(for: ""))
        XCTAssertTrue(ChatNames.isPlaceholder("Phone ending 1234"))
        XCTAssertFalse(ChatNames.isPlaceholder("Ana Ruiz"))
        XCTAssertFalse(ChatNames.isPlaceholder("Dinner @ Ana's"))
    }

    func testUnnamedCountCountsOnlyChatsWithoutAName() {
        func chat(named: Bool, group: Bool) -> ChatItem {
            ChatItem(guid: UUID().uuidString, name: named ? "Ana" : "Phone ending 1234", named: named,
                     isGroup: group, service: "iMessage", members: [], messageCount: 1,
                     lastMessageAt: nil, observed: false, focus: "", project: nil)
        }
        XCTAssertEqual(ChatNames.unnamedCount(in: []), 0)
        XCTAssertEqual(ChatNames.unnamedCount(in: [chat(named: true, group: true), chat(named: true, group: false)]), 0)
        XCTAssertEqual(ChatNames.unnamedCount(in: [chat(named: true, group: true), chat(named: false, group: false),
                                                   chat(named: false, group: true)]), 2)
    }

    func testAPersonNamedByContactsHasAName() {
        func chat(_ name: String, members: [String] = [], group: Bool = false) -> ChatItem {
            ChatItem(guid: UUID().uuidString, name: name, named: false, isGroup: group, service: "iMessage",
                     members: members, messageCount: 1, lastMessageAt: nil, observed: false, focus: "", project: nil)
        }
        XCTAssertFalse(ChatNames.lacksName(chat("Ana Ruiz")))
        XCTAssertEqual(ChatNames.avatarLabel(for: chat("Ana Ruiz")), "Ana Ruiz")
        XCTAssertEqual(ChatNames.avatarLabel(for: chat("Ana, Ben, Cy and 2 more", members: ["Ana"], group: true)), "")
        XCTAssertTrue(ChatNames.lacksName(chat("Phone ending 1234")))
        XCTAssertFalse(ChatNames.lacksName(chat("Ana, Ben", members: ["Ana", "Ben"], group: true)))
        XCTAssertTrue(ChatNames.lacksName(chat("Ana, Phone ending 1234", members: ["Ana", "Phone ending 1234"], group: true)))
    }
}

final class EventBox: @unchecked Sendable {
    private var events: [CommandEvent] = []
    private let lock = NSLock()
    func add(_ event: CommandEvent) { lock.lock(); events.append(event); lock.unlock() }
    var all: [CommandEvent] { lock.lock(); defer { lock.unlock() }; return events }
}
