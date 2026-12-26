import Foundation

/// Pure name logic for the chat list, kept out of the views so it can be
/// tested without a window. A group chat carries its own name; a person's
/// name only exists when Contacts supplied one, so an unmatched number
/// arrives as a placeholder like "Phone ending 1234".
public enum ChatNames {
    /// True when a label is a stand-in for a person, not a name: the
    /// "Phone ending …" label, an email address, or a bare phone number.
    public static func isPlaceholder(_ label: String) -> Bool {
        let trimmed = label.trimmingCharacters(in: .whitespaces)
        if trimmed.isEmpty { return true }
        if trimmed.lowercased().hasPrefix("phone ending") { return true }
        if trimmed.range(of: #"^[^\s@]+@[^\s@]+\.[^\s@]+$"#, options: .regularExpression) != nil { return true }
        let phoneCharacters = CharacterSet(charactersIn: "+0123456789()-. ")
        return trimmed.unicodeScalars.allSatisfy { phoneCharacters.contains($0) }
            && trimmed.contains(where: \.isNumber)
    }

    /// "Ana Ruiz" → "AR", "Ana" → "A". Nil for placeholders and labels with
    /// no letters, so the view can fall back to a person or group icon.
    public static func initials(for label: String) -> String? {
        guard !isPlaceholder(label) else { return nil }
        let words = label.split(whereSeparator: \.isWhitespace)
        let letters = words.compactMap { word in word.first(where: \.isLetter) }
        guard let first = letters.first else { return nil }
        if letters.count == 1 { return String(first).uppercased() }
        return (String(first) + String(letters[letters.count - 1])).uppercased()
    }

    /// True when the chat still shows a stand-in for someone. `named` only says
    /// the chat has its own title; Contacts names a person through the label.
    public static func lacksName(_ chat: ChatItem) -> Bool {
        guard !chat.named else { return false }
        return chat.isGroup && !chat.members.isEmpty
            ? chat.members.contains(where: isPlaceholder)
            : isPlaceholder(chat.name)
    }

    /// The label an avatar takes initials from. An untitled group's label is
    /// only a list of its members, so it gets the group icon instead.
    public static func avatarLabel(for chat: ChatItem) -> String {
        chat.isGroup && !chat.named ? "" : chat.name
    }

    /// Chats still showing a stand-in. Drives the "names aren't loaded"
    /// banner in the chat list.
    public static func unnamedCount(in chats: [ChatItem]) -> Int {
        chats.filter(lacksName).count
    }
}
