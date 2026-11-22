import Foundation
import Security
import os

private let log = Logger(subsystem: "app.tiza", category: "keys")

/// The class keys of this iPhone, in the keychain (plan D15): one generic password per class, with service
/// `app.tiza.classKey` and the class id as account, readable after the first unlock, only on this device and never
/// synced. A key reaches the phone only through the link QR or the recovery code, and it never goes to Firebase, to a
/// log, to `UserDefaults` or to the pasteboard: the log gets only the keychain's status codes.
///
/// Keys stay when the teacher signs out: class ids are random, so a key opens only its own class, and signing in again
/// does not ask to link the phone again.
struct ClassKeyStore: Sendable {
    static let service = "app.tiza.classKey"

    /// The keychain did not save the key; `status` is its `OSStatus`.
    struct SaveError: Error {
        let status: OSStatus
    }

    /// The item of `classId`: these attributes are its whole primary key, so every call finds the same item.
    private func item(_ classId: String) -> [CFString: Any] {
        [
            kSecClass: kSecClassGenericPassword,
            kSecAttrService: Self.service,
            kSecAttrAccount: classId,
            kSecAttrSynchronizable: false,
        ]
    }

    /// The key of the class, or nil if this iPhone has none (or the keychain could not be read).
    func load(_ classId: String) -> Data? {
        var query = item(classId)
        query[kSecReturnData] = true
        query[kSecMatchLimit] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        guard status == errSecSuccess else {
            if status != errSecItemNotFound { log.error("load failed: OSStatus \(status, privacy: .public)") }
            return nil
        }
        return result as? Data
    }

    /// Saves the key of the class, replacing the one it had.
    func save(_ classId: String, _ key: Data) throws {
        let attributes: [CFString: Any] = [
            kSecValueData: key,
            kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]
        var status = SecItemAdd(item(classId).merging(attributes) { $1 } as CFDictionary, nil)
        if status == errSecDuplicateItem {
            status = SecItemUpdate(item(classId) as CFDictionary, attributes as CFDictionary)
        }
        guard status == errSecSuccess else {
            log.error("save failed: OSStatus \(status, privacy: .public)")
            throw SaveError(status: status)
        }
    }

    func delete(_ classId: String) {
        let status = SecItemDelete(item(classId) as CFDictionary)
        if status != errSecSuccess && status != errSecItemNotFound {
            log.error("delete failed: OSStatus \(status, privacy: .public)")
        }
    }
}
