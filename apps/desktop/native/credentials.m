// Loaded into the signed Electron bridge process so SecItem sees the app's entitlements.
#import <Foundation/Foundation.h>
#import <Security/Security.h>
#include <node_api.h>

static NSString *argument(napi_env env, napi_value value) {
    size_t size;
    if (napi_get_value_string_utf8(env, value, NULL, 0, &size) != napi_ok) return nil;
    NSMutableData *bytes = [NSMutableData dataWithLength:size + 1];
    if (napi_get_value_string_utf8(env, value, bytes.mutableBytes, size + 1, &size) != napi_ok) return nil;
    return [[NSString alloc] initWithBytes:bytes.bytes length:size encoding:NSUTF8StringEncoding];
}

static NSMutableDictionary *query(NSString *service, NSString *account) {
    return [@{(__bridge id)kSecClass: (__bridge id)kSecClassGenericPassword,
              (__bridge id)kSecAttrService: service, (__bridge id)kSecAttrAccount: account,
              (__bridge id)kSecUseDataProtectionKeychain: @YES,
              (__bridge id)kSecUseAuthenticationUI: (__bridge id)kSecUseAuthenticationUIFail} mutableCopy];
}

static OSStatus put(NSString *service, NSString *account, NSData *value) {
    NSMutableDictionary *item = query(service, account);
    NSDictionary *changes = @{(__bridge id)kSecValueData: value};
    OSStatus status = SecItemUpdate((__bridge CFDictionaryRef)item, (__bridge CFDictionaryRef)changes);
    if (status != errSecItemNotFound) return status;
    [item addEntriesFromDictionary:changes];
    item[(__bridge id)kSecAttrAccessible] = (__bridge id)kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly;
    return SecItemAdd((__bridge CFDictionaryRef)item, NULL);
}

static OSStatus get(NSString *service, NSString *account, NSData **value) {
    NSMutableDictionary *item = query(service, account);
    item[(__bridge id)kSecReturnData] = @YES;
    CFTypeRef result = NULL;
    OSStatus status = SecItemCopyMatching((__bridge CFDictionaryRef)item, &result);
    *value = CFBridgingRelease(result);
    return status;
}

// Search only this installation's old generic passwords. The file-keychain API's process-wide
// interaction switch also covers ACL prompts when retrieving an item's secret.
static OSStatus readLegacy(NSString *service, NSMutableDictionary *entries) {
    OSStatus status = SecKeychainSetUserInteractionAllowed(false);
    if (status != errSecSuccess) return status;
    NSDictionary *query = @{(__bridge id)kSecClass: (__bridge id)kSecClassGenericPassword,
                            (__bridge id)kSecAttrService: service,
                            (__bridge id)kSecUseDataProtectionKeychain: @NO,
                            (__bridge id)kSecMatchLimit: (__bridge id)kSecMatchLimitAll,
                            (__bridge id)kSecReturnAttributes: @YES,
                            (__bridge id)kSecReturnRef: @YES};
    CFTypeRef result = NULL;
    status = SecItemCopyMatching((__bridge CFDictionaryRef)query, &result);
    NSArray *items = CFBridgingRelease(result);
    for (NSDictionary *item in items) {
        UInt32 size = 0;
        void *bytes = NULL;
        status = SecKeychainItemCopyContent((__bridge SecKeychainItemRef)item[(__bridge id)kSecValueRef],
                                            NULL, NULL, &size, &bytes);
        if (status != errSecSuccess) break;
        entries[item[(__bridge id)kSecAttrAccount]] = [NSData dataWithBytes:bytes length:size];
        SecKeychainItemFreeContent(NULL, bytes);
    }
    if (status == errSecItemNotFound || status == errSecInteractionNotAllowed || status == errSecAuthFailed) {
        if (status != errSecItemNotFound) NSLog(@"Legacy connection needs passkey reconnection (OSStatus %d)", (int)status);
        [entries removeAllObjects];
        return errSecSuccess;
    }
    return status;
}

// Publish the new namespace only after every readable legacy item is protected. A retry after
// interruption starts in a fresh namespace and can never expose a partial machine identity.
static OSStatus initialize(NSString *service, NSData **active) {
    OSStatus status = get(service, @"active-store", active);
    if (status != errSecItemNotFound) return status;
    NSMutableDictionary *entries = [NSMutableDictionary dictionary];
    status = readLegacy(service, entries);
    if (status != errSecSuccess) return status;
    NSString *prefix = entries.count ? @"legacy" : @"fresh";
    NSString *target = [NSString stringWithFormat:@"%@-%@-%@", service, prefix, NSUUID.UUID.UUIDString];
    for (NSString *account in entries) {
        status = put(target, account, entries[account]);
        if (status != errSecSuccess) return status;
    }
    *active = [target dataUsingEncoding:NSUTF8StringEncoding];
    return put(service, @"active-store", *active);
}

static napi_value operate(napi_env env, napi_callback_info info) {
    @autoreleasepool {
        size_t count = 4;
        napi_value args[4], output;
        napi_get_cb_info(env, info, &count, args, NULL, NULL);
        NSString *op = count >= 3 ? argument(env, args[0]) : nil;
        NSString *service = count >= 3 ? argument(env, args[1]) : nil;
        NSString *account = count >= 3 ? argument(env, args[2]) : nil;
        NSString *value = count == 4 ? argument(env, args[3]) : nil;
        NSData *result = nil;
        OSStatus status = errSecParam;
        if (service && account) {
            if ([op isEqual:@"initialize"]) status = initialize(service, &result);
            if ([op isEqual:@"get"]) status = get(service, account, &result);
            if ([op isEqual:@"set"] && value) status = put(service, account, [value dataUsingEncoding:NSUTF8StringEncoding]);
            if ([op isEqual:@"delete"]) status = SecItemDelete((__bridge CFDictionaryRef)query(service, account));
        }
        if (status == errSecItemNotFound && ([op isEqual:@"get"] || [op isEqual:@"delete"])) status = errSecSuccess;
        if (status != errSecSuccess) {
            NSString *reason = CFBridgingRelease(SecCopyErrorMessageString(status, NULL));
            NSString *message = [NSString stringWithFormat:@"Mac credential storage: %@ (OSStatus %d)", reason, (int)status];
            napi_throw_error(env, "MAC_CREDENTIAL_STORAGE", message.UTF8String);
            return NULL;
        }
        if (result) napi_create_string_utf8(env, result.bytes ?: "", result.length, &output);
        else napi_get_null(env, &output);
        return output;
    }
}

NAPI_MODULE_INIT() {
    napi_value function;
    napi_create_function(env, "operate", NAPI_AUTO_LENGTH, operate, NULL, &function);
    return function;
}
