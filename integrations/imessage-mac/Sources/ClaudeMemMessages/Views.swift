import AppKit
import MessagesObserverKit
import SwiftUI

struct ContentView: View {
    @EnvironmentObject var model: AppModel

    var body: some View {
        VStack(spacing: 0) {
            Picker("Message source", selection: Binding(get: { model.selectedSource }, set: model.selectSource)) {
                ForEach(MessageSource.allCases, id: \.self) { Text($0.title).tag($0) }
            }
            .pickerStyle(.segmented)
            .frame(maxWidth: 420)
            .padding(10)
            Divider()
            if model.source == .mac, !model.pendingOptOuts.isEmpty && model.savingPicks.isEmpty {
                HStack {
                    Text("Listening is paused until your chat choices are saved.")
                    Button("Retry") { model.retryOptOuts() }
                }.padding(8)
            }
            if model.source == .photon {
                PhotonView()
            } else if model.needsSetup {
                SetupView()
            } else {
                ChatsView()
            }
        }
        .frame(minWidth: 760, minHeight: 520)
        .task { await model.refreshAll() }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in
            // Coming back from System Settings: check again without a click.
            if model.needsSetup {
                Task { await model.refreshAll() }
            } else if model.source == .mac {
                Task { await model.refreshContactNamesIfGranted() }
            }
        }
    }
}

// MARK: - Setup

struct SetupView: View {
    @EnvironmentObject var model: AppModel

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                VStack(alignment: .leading, spacing: 6) {
                    Text("Set up Claude-Mem Messages").font(.largeTitle.bold())
                    Text("Pick the chats you want remembered. New messages in those chats become notes in your Claude-Mem, on this Mac. Nothing is ever sent to a chat.")
                        .foregroundStyle(.secondary)
                }

                StepCard(number: 1, title: "Allow Full Disk Access", done: model.access == .granted) {
                    VStack(alignment: .leading, spacing: 10) {
                        switch model.access {
                        case .granted:
                            Text("Messages is readable.")
                        case .noDatabase:
                            Text("This Mac has no Messages history yet. Sign in to Messages with your Apple Account, then check again.")
                        case .denied:
                            Text("macOS keeps your messages private, so the app needs Full Disk Access to read them. macOS can't ask for it with a pop-up: you turn it on yourself.")
                            VStack(alignment: .leading, spacing: 4) {
                                Text("1. Click Open Full Disk Access below.")
                                Text("2. Turn on Claude-Mem Messages. If it isn't listed, click +, and pick it in Applications (Show the App finds it).")
                                Text("3. macOS may ask you to quit and reopen the app. Do that, and this step turns green.")
                            }
                            .font(.callout)
                            HStack {
                                Button("Open Full Disk Access") { model.openFullDiskAccessSettings() }
                                    .buttonStyle(.borderedProminent)
                                Button("Show the App") { model.revealAppInFinder() }
                                Button("Check Again") { Task { await model.refreshAll() } }
                            }
                        }
                    }
                }

                StepCard(number: 2, title: "Connect to Claude-Mem", done: model.launch != nil && model.workerReachable) {
                    WorkerConnectionView()
                    if let problem = model.commandProblem { Text(problem).foregroundStyle(.red) }
                }

                StepCard(number: 3, title: "Pick chats", done: false) {
                    Text("Once the first two steps are green, your chats show up here. Tick the ones to observe and say what to watch for in each.")
                }

                HStack {
                    Spacer()
                    Button("Check Again") { Task { await model.refreshAll() } }
                        .keyboardShortcut("r")
                }
            }
            .padding(28)
            .frame(maxWidth: 680, alignment: .leading)
        }
    }
}

struct WorkerConnectionView: View {
    @EnvironmentObject var model: AppModel
    var body: some View {
        if model.workerReachable {
            Text("Claude-Mem is running at \(model.workerURL).")
        } else {
            Text("Start your installed Claude-Mem worker in Terminal, then check again.")
            Text("npx claude-mem start").font(.body.monospaced()).textSelection(.enabled)
            Text("First install: npx claude-mem install").font(.callout).textSelection(.enabled)
            Button("Check Connection") { Task { await model.refreshAll() } }
        }
    }
}

struct PhotonView: View {
    @EnvironmentObject var model: AppModel
    @State private var projectID = ""
    @State private var secret = ""
    @State private var replace = false

    var body: some View {
        VStack(spacing: 0) {
            Form {
                Section("Photon group observer") {
                    Text("Add your dedicated Photon iMessage line to each group you want Claude-Mem to remember. Listening starts with new group messages.")
                    if model.photonConfigured {
                        LabeledContent("Photon project", value: "Connected")
                        ForEach(model.photonNumbers, id: \.self) { number in
                            LabeledContent("Add to your groups", value: number).textSelection(.enabled)
                        }
                        Button(replace ? "Cancel" : "Change Project") { replace.toggle(); secret = "" }
                            .disabled(model.listener != .stopped && !listenerFailed)
                    }
                    if !model.photonConfigured || replace {
                        Link("Open Photon project settings", destination: URL(string: "https://app.photon.codes")!)
                        TextField("Project ID", text: $projectID)
                        SecureField("Project secret", text: $secret)
                        Button(model.connectingPhoton ? "Connecting…" : "Connect Project") {
                            let submitted = secret
                            secret = ""
                            Task {
                                await model.connectPhoton(projectID: projectID, secret: submitted)
                                if model.commandProblem == nil { replace = false }
                            }
                        }
                        .disabled(model.connectingPhoton || projectID.isEmpty || secret.isEmpty || model.launch == nil)
                    }
                    if let problem = model.commandProblem { Text(problem).foregroundStyle(.red) }
                }
                Section("Claude-Mem") { WorkerConnectionView() }
                Section {
                    HStack { ListenerBadge(); Spacer(); ListenButton() }
                    Toggle("Start listening when the app opens", isOn: $model.listenOnLaunch)
                    Toggle("Open at login", isOn: Binding(get: { model.opensAtLogin }, set: { model.opensAtLogin = $0 }))
                }
            }
            .formStyle(.grouped)
            ActivityView().frame(minHeight: 65, maxHeight: 150)
        }
    }

    private var listenerFailed: Bool {
        if case .failed = model.listener { return true }
        return false
    }
}

struct StepCard<Content: View>: View {
    let number: Int
    let title: String
    let done: Bool
    @ViewBuilder var content: Content

    var body: some View {
        HStack(alignment: .top, spacing: 14) {
            ZStack {
                Circle().fill(done ? Color.green : Color.accentColor).frame(width: 28, height: 28)
                if done {
                    Image(systemName: "checkmark").font(.system(size: 13, weight: .bold)).foregroundStyle(.white)
                } else {
                    Text("\(number)").font(.system(size: 14, weight: .bold)).foregroundStyle(.white)
                }
            }
            VStack(alignment: .leading, spacing: 8) {
                Text(title).font(.title3.bold())
                content
            }
            Spacer(minLength: 0)
        }
        .padding(16)
        .background(.background.secondary, in: RoundedRectangle(cornerRadius: 12))
    }
}

// MARK: - Chats

struct ChatsView: View {
    @EnvironmentObject var model: AppModel

    var body: some View {
        NavigationSplitView {
            VStack(spacing: 0) {
                if model.showingHidden {
                    HStack {
                        Text("Hidden chats").font(.headline)
                        Spacer()
                        Button("Show all chats") { model.showingHidden = false }
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 8)
                } else {
                    Picker("Show", selection: $model.filter) {
                        ForEach(ChatFilter.allCases) { Text($0.rawValue).tag($0) }
                    }
                    .pickerStyle(.segmented)
                    .labelsHidden()
                    .padding(8)
                }
                HStack(spacing: 8) {
                    Text("Newest first")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .accessibilityAddTraits(.isHeader)
                    Spacer()
                    if !model.showingHidden, model.hiddenCount > 0 {
                        Button("Hidden (\(model.hiddenCount))") { model.showingHidden = true }
                            .font(.caption)
                            .buttonStyle(.borderless)
                            .help("Chats you hid from this list. Hiding does not stop observing.")
                    }
                }
                .padding(.horizontal, 12)
                .padding(.bottom, 4)
                if model.showsContactsBanner, !model.showingHidden {
                    ContactsNamesBanner()
                }
                List(selection: $model.selection) {
                    ForEach(model.visibleChats) { chat in
                        ChatRow(chat: chat).tag(chat.guid)
                    }
                }
                .overlay {
                    if model.visibleChats.isEmpty {
                        ContentUnavailableView(emptyTitle, systemImage: emptyIcon)
                    }
                }
                if model.hiddenMatches > 0 {
                    Button(hiddenMatchTitle) { model.showingHidden = true }
                        .font(.caption)
                        .buttonStyle(.borderless)
                        .padding(.bottom, 6)
                }
            }
            .searchable(text: $model.search, placement: .sidebar, prompt: "Search chats or people")
            .navigationSplitViewColumnWidth(min: 280, ideal: 320)
        } detail: {
            VStack(spacing: 0) {
                if let guid = model.selection, let chat = model.chats.first(where: { $0.guid == guid }) {
                    ChatDetail(chat: chat)
                } else {
                    OverviewView()
                }
                Divider()
                ActivityView().frame(height: 150)
            }
        }
        .toolbar {
            ToolbarItem(placement: .status) { ListenerBadge() }
            ToolbarItemGroup {
                Button { Task { await model.loadChats() } } label: { Label("Reload Chats", systemImage: "arrow.clockwise") }
                    .keyboardShortcut("r")
                ListenButton()
            }
        }
    }

    private var emptyTitle: String {
        if model.loadingChats { return "Loading chats…" }
        if model.showingHidden { return "No hidden chats" }
        if !model.search.trimmingCharacters(in: .whitespaces).isEmpty { return "No matching chats" }
        return "No chats"
    }

    private var emptyIcon: String {
        if model.showingHidden { return "eye.slash" }
        if !model.search.trimmingCharacters(in: .whitespaces).isEmpty { return "magnifyingglass" }
        return "bubble.left.and.bubble.right"
    }

    private var hiddenMatchTitle: String {
        let count = model.hiddenMatches
        return count == 1 ? "1 hidden chat matches this search" : "\(count) hidden chats match this search"
    }
}

/// Why some chats have no name, and the one click that fixes it. Group names
/// come from the chat itself, so groups read fine while people's names are
/// missing; those come from Contacts and are not loaded yet.
struct ContactsNamesBanner: View {
    @EnvironmentObject var model: AppModel

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: "person.crop.circle.badge.questionmark")
                .font(.title3)
                .foregroundStyle(.orange)
            VStack(alignment: .leading, spacing: 4) {
                Text(title).font(.callout.bold())
                Text(message)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                ContactsActionButton()
            }
            Spacer(minLength: 0)
        }
        .padding(10)
        .background(Color.orange.opacity(0.12), in: RoundedRectangle(cornerRadius: 10))
        .padding(.horizontal, 10)
        .padding(.bottom, 8)
    }

    private var title: String {
        let count = model.unnamedChatCount
        return count == 1 ? "1 chat is missing names" : "\(count) chats are missing names"
    }

    private var message: String {
        if model.contactsAccess == .denied {
            return "People's names come from Contacts, and Contacts access is off, so you see a phone number or email address instead."
        }
        return "People's names come from Contacts, and they aren't loaded yet, so you see a phone number or email address instead."
    }
}

/// The Contacts fix, shared by the banner and the chat detail: ask for
/// access when it can still be asked, open Settings when it was refused.
struct ContactsActionButton: View {
    @EnvironmentObject var model: AppModel

    var body: some View {
        if model.contactsAccess == .denied {
            Button("Allow Contacts in Settings") { model.openContactsSettings() }
                .font(.caption)
        } else {
            Button("Use Names from Contacts") { Task { await model.importContacts() } }
                .font(.caption)
        }
    }
}

/// Initials in a circle, so chats are told apart at a glance. A chat with no
/// name gets a person or group icon instead of initials from its stand-in
/// label.
struct ChatAvatar: View {
    let label: String
    let isGroup: Bool
    var size: CGFloat = 34

    var body: some View {
        ZStack {
            Circle().fill(initials == nil ? Color.secondary.opacity(0.15) : Color.accentColor.opacity(0.18))
            if let initials {
                Text(initials)
                    .font(.system(size: size * 0.38, weight: .semibold))
                    .foregroundStyle(Color.accentColor)
            } else {
                Image(systemName: isGroup ? "person.3.fill" : "person.fill")
                    .font(.system(size: size * 0.42))
                    .foregroundStyle(.secondary)
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }

    private var initials: String? { ChatNames.initials(for: label) }
}

struct ChatRow: View {
    @EnvironmentObject var model: AppModel
    let chat: ChatItem

    var body: some View {
        HStack(spacing: 10) {
            Toggle("", isOn: Binding(get: { chat.observed }, set: { model.setObserved(chat.guid, $0) }))
                .disabled(model.savingPicks.contains(chat.guid))
                .toggleStyle(.checkbox)
                .labelsHidden()
                .help(chat.observed ? "Stop observing this chat" : "Observe this chat")
            ChatAvatar(label: ChatNames.avatarLabel(for: chat), isGroup: chat.isGroup)
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(chat.name).fontWeight(.semibold).lineLimit(1)
                    if chat.observed {
                        Text("Observing")
                            .font(.caption2.bold())
                            .foregroundStyle(.green)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(Color.green.opacity(0.15), in: Capsule())
                    }
                }
                Text(subtitle).font(.caption).foregroundStyle(.secondary).lineLimit(2)
            }
            Spacer(minLength: 4)
            if let date = chat.lastMessageDate {
                Text(ChatActivityLabel.text(for: date, now: Date()))
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.trailing)
                    .frame(minWidth: 76, alignment: .trailing)
                    .help("Latest message. Newest first.")
            }
        }
        .padding(.vertical, 2)
        .contextMenu {
            Button(model.isHidden(chat.guid) ? "Show in List" : "Hide Chat") {
                model.setHidden(chat.guid, !model.isHidden(chat.guid))
            }
        }
        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
            Button(model.isHidden(chat.guid) ? "Show" : "Hide") {
                model.setHidden(chat.guid, !model.isHidden(chat.guid))
            }
        }
    }

    private var subtitle: String {
        if !chat.focus.isEmpty && chat.observed { return "Watching for: \(chat.focus)" }
        if chat.isGroup { return chat.members.joined(separator: ", ") }
        // An unnamed person is just a number ending; the service and count
        // are what tell two of those rows apart.
        if ChatNames.lacksName(chat) { return "\(chat.service) · \(chat.messageCount) messages" }
        return "\(chat.messageCount) messages"
    }
}

struct ChatDetail: View {
    @EnvironmentObject var model: AppModel
    let chat: ChatItem
    @State private var focus = ""

    private let examples = [
        "Plans, dates and who's bringing what",
        "Money: who paid, who owes, amounts",
        "Decisions and action items for the project",
        "Recommendations: places, books, links people share",
    ]

    private var unnamedMessage: String {
        let missing = chat.isGroup ? "Some people here have no name" : "This chat has no name"
        if model.contactsAccess == .granted {
            return chat.isGroup
                ? "\(missing) because they aren't in Contacts. Add them there and their names show up here."
                : "\(missing) because the person isn't in Contacts. Add them there and the name shows up here."
        }
        if model.contactsAccess == .denied {
            return "\(missing) because Contacts access is off. People's names come from Contacts."
        }
        return "\(missing) because people's names come from Contacts, and they aren't loaded yet."
    }

    var body: some View {
        Form {
            Section {
                HStack(spacing: 12) {
                    ChatAvatar(label: ChatNames.avatarLabel(for: chat), isGroup: chat.isGroup, size: 44)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(chat.name).font(.title3.bold())
                        Text(chat.isGroup ? "Group chat" : "Conversation")
                            .font(.callout)
                            .foregroundStyle(.secondary)
                    }
                    Spacer(minLength: 0)
                    if chat.observed {
                        Text("Observing")
                            .font(.caption.bold())
                            .foregroundStyle(.green)
                            .padding(.horizontal, 8)
                            .padding(.vertical, 3)
                            .background(Color.green.opacity(0.15), in: Capsule())
                    }
                }
                .padding(.vertical, 4)
                if ChatNames.lacksName(chat) {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(unnamedMessage)
                            .font(.callout)
                            .foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                        if model.contactsAccess != .granted {
                            ContactsActionButton()
                        }
                    }
                }
                LabeledContent("Messages", value: "\(chat.messageCount)")
                Toggle("Observe this chat", isOn: Binding(get: { chat.observed }, set: { model.setObserved(chat.guid, $0) }))
                    .disabled(model.savingPicks.contains(chat.guid))
            }
            if !chat.members.isEmpty {
                Section("People") {
                    ForEach(Array(chat.members.enumerated()), id: \.offset) { _, member in
                        HStack(spacing: 10) {
                            ChatAvatar(label: member, isGroup: false, size: 28)
                            VStack(alignment: .leading, spacing: 1) {
                                Text(member)
                                    .foregroundStyle(ChatNames.isPlaceholder(member) ? .secondary : .primary)
                                if model.contactsAccess == .granted, ChatNames.isPlaceholder(member) {
                                    Text("No name in Contacts")
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                }
                            }
                            Spacer(minLength: 0)
                        }
                    }
                }
            }
            Section {
                TextField("Anything worth remembering", text: $focus, axis: .vertical)
                    .lineLimit(3...6)
                    .onChange(of: focus) { _, value in model.setFocus(chat.guid, value) }
                Menu("Examples") {
                    ForEach(examples, id: \.self) { example in
                        Button(example) { focus = example }
                    }
                }
                .fixedSize()
            } header: {
                Text("Observe for")
            } footer: {
                Text("Claude-Mem gives this the most attention when it writes notes on this chat. It applies from the next conversation in the chat.")
            }
            Section("Where the notes go") {
                if let project = chat.project {
                    LabeledContent("Claude-Mem project", value: project).textSelection(.enabled)
                } else {
                    Text("A Claude-Mem project named after this chat is made with the first notes.")
                        .foregroundStyle(.secondary)
                }
                Text("Only new messages are read, from when the app starts listening. Older history isn't imported.")
                    .font(.callout).foregroundStyle(.secondary)
            }
        }
        .formStyle(.grouped)
        .onAppear { focus = chat.focus }
        .onChange(of: chat.guid) { _, _ in focus = chat.focus }
    }
}

struct OverviewView: View {
    @EnvironmentObject var model: AppModel
    @State private var defaultFocus = ""

    var body: some View {
        Form {
            Section("Observing") {
                LabeledContent("Chats picked", value: "\(model.observedCount)")
                LabeledContent("Conversations sent", value: "\(model.sent)")
                if model.skipped > 0 { LabeledContent("Skipped", value: "\(model.skipped)") }
                if model.observedCount == 0 {
                    Text("Tick a chat on the left to start.").foregroundStyle(.secondary)
                }
            }
            Section {
                TextField("For example: plans, decisions and promises", text: $defaultFocus, axis: .vertical)
                    .lineLimit(2...4)
                    .onChange(of: defaultFocus) { _, value in model.saveDefaultFocus(value) }
            } header: {
                Text("Observe for, in every chat")
            } footer: {
                Text("Used for chats that don't have their own.")
            }
            Section("Names") {
                Text("Chats and notes use people's names from Contacts. A number with no match shows as \"Phone ending 1234\".")
                    .foregroundStyle(.secondary)
                if model.contactsAccess == .denied {
                    Button("Allow Contacts in Settings") { model.openContactsSettings() }
                } else {
                    Button("Use Names from Contacts") { Task { await model.importContacts() } }
                }
            }
            Section("App") {
                Toggle("Start listening when the app opens", isOn: $model.listenOnLaunch)
                Toggle("Open at login", isOn: Binding(get: { model.opensAtLogin }, set: { model.opensAtLogin = $0 }))
                LabeledContent("Claude-Mem", value: model.workerReachable ? "Running at \(model.workerURL)" : "Not running")
            }
        }
        .formStyle(.grouped)
        .onAppear { defaultFocus = model.defaultFocus }
    }
}

struct ActivityView: View {
    @EnvironmentObject var model: AppModel

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text("Activity").font(.caption.bold()).foregroundStyle(.secondary).padding([.horizontal, .top], 10)
            ScrollViewReader { proxy in
                List(model.log) { line in
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(line.at, format: .dateTime.hour().minute().second())
                            .font(.caption.monospacedDigit()).foregroundStyle(.tertiary)
                        Text(line.text).font(.caption)
                            .foregroundStyle(line.level == "warn" ? Color.orange : Color.primary)
                            .textSelection(.enabled)
                    }
                    .id(line.id)
                }
                .listStyle(.plain)
                .onChange(of: model.log.count) { _, _ in
                    if let last = model.log.last { proxy.scrollTo(last.id, anchor: .bottom) }
                }
            }
        }
    }
}

struct ListenerBadge: View {
    @EnvironmentObject var model: AppModel

    var body: some View {
        HStack(spacing: 6) {
            Circle().fill(color).frame(width: 8, height: 8)
            Text(text).font(.callout)
        }
        .help(help)
    }

    private var color: Color {
        switch model.listener {
        case .listening: return .green
        case .starting: return .yellow
        case .failed: return .red
        case .stopped: return .secondary
        }
    }

    private var text: String {
        switch model.listener {
        case let .listening(count): return model.source == .photon ? "Listening to Photon groups" : "Listening to \(count) chat\(count == 1 ? "" : "s")"
        case .starting: return "Starting…"
        case .failed: return "Stopped with a problem"
        case .stopped: return "Not listening"
        }
    }

    private var help: String {
        if case let .failed(message) = model.listener { return message }
        return text
    }
}

struct ListenButton: View {
    @EnvironmentObject var model: AppModel

    var body: some View {
        switch model.listener {
        case .listening, .starting:
            Button { model.stopListening() } label: { Label("Stop", systemImage: "stop.fill") }
        default:
            Button { model.startListening() } label: { Label("Listen", systemImage: "play.fill") }
                .disabled(!model.canListen)
        }
    }
}

struct MenuBarContent: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.openWindow) private var openWindow

    var body: some View {
        Text(statusLine)
        Divider()
        switch model.listener {
        case .listening, .starting:
            Button("Stop Listening") { model.stopListening() }
        default:
            Button("Start Listening") { model.startListening() }.disabled(!model.canListen)
        }
        Button("Open Claude-Mem Messages") {
            openWindow(id: "main")
            NSApp.activate(ignoringOtherApps: true)
        }
        Divider()
        Button("Quit") { NSApp.terminate(nil) }.keyboardShortcut("q")
    }

    private var statusLine: String {
        switch model.listener {
        case let .listening(count): return model.source == .photon ? "Listening to Photon groups · \(model.sent) sent" : "Listening to \(count) chat\(count == 1 ? "" : "s") · \(model.sent) sent"
        case .starting: return "Starting…"
        case let .failed(message): return "Stopped: \(message)"
        case .stopped: return "Not listening"
        }
    }
}
