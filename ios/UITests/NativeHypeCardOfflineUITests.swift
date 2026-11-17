import XCTest

/// Runs against a dedicated, already signed-in development owner on an Apple
/// simulator or iPhone. Each visibility mode is run separately because the
/// owner preview endpoint intentionally returns either a public or private card.
@MainActor
final class NativeHypeCardOfflineUITests: XCTestCase {
    private func requireVisibility(_ expected: String) throws {
        guard ProcessInfo.processInfo.environment["PIXL_HYPE_CARD_OFFLINE_VISIBILITY"] == expected else {
            throw XCTSkip(
                "Set PIXL_HYPE_CARD_OFFLINE_VISIBILITY=\(expected) and sign in to a dedicated "
                    + "\(expected) HYPE Card owner before running this test."
            )
        }
    }

    private func openOwnerCard(in app: XCUIApplication, visibility: String) {
        let dashboardCard = app.buttons["dashboard-hype-card"]
        XCTAssertTrue(
            dashboardCard.waitForExistence(timeout: 60),
            "The verified owner's saved dashboard must remain available."
        )
        dashboardCard.tap()

        let card = app.descendants(matching: .any)["native-hype-card"]
        XCTAssertTrue(card.waitForExistence(timeout: 30), "The owner HYPE Card should render.")
        XCTAssertEqual(
            card.value as? String,
            "Photo saved on this iPhone",
            "The owner's photo must come from the private offline snapshot, not a network image."
        )

        let privatePreview = app.descendants(matching: .any)["native-hype-card-private-preview"]
        if visibility == "hidden" {
            XCTAssertTrue(privatePreview.exists, "A hidden card remains available only to its owner.")
        } else {
            XCTAssertFalse(privatePreview.exists, "A public owner card must not be rendered as a private preview.")
        }
    }

    private func reveal(_ element: XCUIElement, in app: XCUIApplication) {
        for _ in 0..<20 where !element.isHittable {
            app.swipeUp()
        }
        XCTAssertTrue(element.isHittable, "The HYPE Card settings control should be reachable.")
    }

    private func replaceText(in field: XCUIElement, with value: String, in app: XCUIApplication) {
        field.tap()
        if let currentValue = field.value as? String,
           currentValue != (field.placeholderValue as? String),
           !currentValue.isEmpty {
            field.press(forDuration: 1)
            let selectAll = app.menuItems["Select All"]
            if selectAll.waitForExistence(timeout: 2) {
                selectAll.tap()
                field.typeText(XCUIKeyboardKey.delete.rawValue)
            } else {
                field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: currentValue.count))
            }
        }
        if !value.isEmpty {
            field.typeText(value)
        }
        let done = app.keyboards.buttons["Done"]
        if done.waitForExistence(timeout: 2) {
            done.tap()
        } else {
            field.typeText("\n")
        }
    }

    private func exerciseOfflineRestore(visibility: String) throws {
        try requireVisibility(visibility)
        continueAfterFailure = false

        let app = XCUIApplication()
        app.launch()
        openOwnerCard(in: app, visibility: visibility)

        let statsToggle = app.switches["native-hype-card-toggle-stats"]
        XCTAssertTrue(statsToggle.waitForExistence(timeout: 10), "Owner settings must be editable.")
        for _ in 0..<15 where !statsToggle.isHittable { app.swipeUp() }
        XCTAssertTrue(statsToggle.isHittable)
        guard let initialValue = statsToggle.value as? String,
              initialValue == "0" || initialValue == "1" else {
            XCTFail("The stats setting should expose its current switch value.")
            app.terminate()
            return
        }
        statsToggle.tap()
        let localValue = initialValue == "1" ? "0" : "1"
        XCTAssertEqual(statsToggle.value as? String, localValue)
        let localSaveMessage = app.descendants(matching: .any).matching(
            NSPredicate(format: "identifier == %@ AND label CONTAINS[c] %@",
                        "native-hype-card-settings-message", "saved on this iPhone")
        ).firstMatch
        XCTAssertTrue(
            localSaveMessage.waitForExistence(timeout: 10),
            "The local settings draft should be confirmed before terminating the app."
        )
        app.terminate()

        // The app-level offline switch prevents owner API refreshes while
        // preserving the installed app's real Clerk session and device vault.
        app.launchArguments = ["--ui-testing-force-offline"]
        app.launch()
        openOwnerCard(in: app, visibility: visibility)
        let restoredToggle = app.switches["native-hype-card-toggle-stats"]
        XCTAssertTrue(restoredToggle.waitForExistence(timeout: 10))
        for _ in 0..<15 where !restoredToggle.isHittable { app.swipeUp() }
        XCTAssertEqual(
            restoredToggle.value as? String,
            localValue,
            "An unsynced owner setting must survive app termination and offline relaunch."
        )

        let status = app.descendants(matching: .any)["native-hype-card-offline-status"]
        XCTAssertTrue(status.exists, "The owner view should identify the saved offline card.")

        // The public recipient route must remain read-only even though the
        // same installation now contains this owner's private cached preview.
        app.terminate()
        app.launchArguments = ["--ui-testing-shared-hype-card"]
        app.launch()
        XCTAssertTrue(app.staticTexts["Shared HYPE Card"].waitForExistence(timeout: 15))
        let recipientCard = app.descendants(matching: .any)["native-hype-card"]
        XCTAssertTrue(recipientCard.waitForExistence(timeout: 10))
        XCTAssertNotEqual(
            recipientCard.value as? String,
            "Photo saved on this iPhone",
            "A recipient must not inherit the signed-in owner's cached private photo."
        )
        XCTAssertFalse(app.descendants(matching: .any)["native-hype-card-private-preview"].exists)
        XCTAssertFalse(app.buttons["native-hype-card-toggle-public"].exists)
        XCTAssertFalse(app.buttons["native-hype-card-toggle-stats"].exists)
        app.terminate()
    }

    func testPublicOwnerCardPhotoAndSettingsRestoreOffline() throws {
        try exerciseOfflineRestore(visibility: "public")
    }

    func testHiddenOwnerCardPhotoAndSettingsRestoreOffline() throws {
        try exerciseOfflineRestore(visibility: "hidden")
    }

    func testHiddenOwnerCanPreviewVisitorCardWithoutChangingSettings() throws {
        try requireVisibility("hidden")
        continueAfterFailure = false

        let app = XCUIApplication()
        app.launch()
        defer { app.terminate() }
        openOwnerCard(in: app, visibility: "hidden")

        let statsSetting = app.switches["native-hype-card-toggle-stats"]
        let eventsSetting = app.switches["native-hype-card-toggle-events"]
        XCTAssertTrue(statsSetting.waitForExistence(timeout: 10))
        XCTAssertTrue(eventsSetting.exists)
        let statsWereShared = statsSetting.value as? String == "1"
        let eventsWereShared = eventsSetting.value as? String == "1"

        let preview = app.buttons["native-hype-card-view-as-public"]
        XCTAssertTrue(preview.waitForExistence(timeout: 10))
        preview.tap()
        XCTAssertTrue(
            app.descendants(matching: .any)["native-hype-card-public-preview-notice"].waitForExistence(timeout: 10),
            "The owner sees a clear, read-only public preview state."
        )
        XCTAssertTrue(app.buttons["native-hype-card-side-front"].exists)
        XCTAssertTrue(app.buttons["native-hype-card-side-videos"].exists)
        XCTAssertEqual(app.buttons["native-hype-card-side-stats"].exists, statsWereShared)
        XCTAssertEqual(app.buttons["native-hype-card-side-events"].exists, eventsWereShared)
        XCTAssertFalse(
            app.switches["native-hype-card-toggle-public"].exists,
            "Publication controls are not part of the visitor-style preview."
        )
        XCTAssertFalse(app.buttons["native-hype-card-share"].exists)
        XCTAssertTrue(app.buttons["native-hype-card-view-as-public"].label.contains("Exit public preview"))

        app.buttons["native-hype-card-view-as-public"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["native-hype-card-private-preview"].waitForExistence(timeout: 10))
        let publicToggle = app.switches["native-hype-card-toggle-public"]
        reveal(publicToggle, in: app)
        XCTAssertEqual(publicToggle.value as? String, "0", "Opening the preview leaves the card private.")
    }

    func testOwnerCanOpenAndSaveAthleteDetailsFromHypeCard() throws {
        try requireVisibility("public")
        continueAfterFailure = false

        let app = XCUIApplication()
        app.launch()
        defer { app.terminate() }
        openOwnerCard(in: app, visibility: "public")

        let editAthleteDetails = app.buttons["native-hype-card-edit-athlete-details"]
        XCTAssertTrue(editAthleteDetails.waitForExistence(timeout: 10))
        reveal(editAthleteDetails, in: app)
        editAthleteDetails.tap()

        let profileNavigationBar = app.navigationBars["Athlete profile"]
        XCTAssertTrue(profileNavigationBar.waitForExistence(timeout: 10))
        let athleteName = app.textFields["native-athlete-profile-name"]
        XCTAssertTrue(athleteName.waitForExistence(timeout: 10))
        let teamName = app.textFields["native-athlete-profile-team"]
        XCTAssertTrue(teamName.waitForExistence(timeout: 10))
        let suffix = String(UUID().uuidString.prefix(6))
        let updatedAthleteName = "Profile Test \(suffix)"
        let updatedTeamName = "Updated Team \(suffix)"
        replaceText(in: athleteName, with: updatedAthleteName, in: app)
        replaceText(in: teamName, with: updatedTeamName, in: app)
        let save = app.buttons["native-athlete-profile-save"]
        XCTAssertTrue(save.isEnabled, "A linked owner with a saved athlete name can save the existing editor.")
        save.tap()

        let editorDismissed = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "exists == false"),
            object: profileNavigationBar
        )
        XCTAssertEqual(
            XCTWaiter.wait(for: [editorDismissed], timeout: 30),
            .completed,
            "Saving the existing athlete profile should dismiss its editor."
        )
        XCTAssertTrue(
            app.buttons["native-hype-card-edit-athlete-details"].waitForExistence(timeout: 30),
            "Saving athlete details should return to the owner HYPE Card page."
        )
        XCTAssertTrue(
            app.descendants(matching: .any)["native-hype-card-athlete-profile"].exists,
            "The owner profile summary should remain available after the editor returns."
        )
        let updatedCardIdentity = app.descendants(matching: .any)["native-hype-card"].matching(
            NSPredicate(
                format: "label CONTAINS %@ AND label CONTAINS %@",
                updatedAthleteName,
                updatedTeamName
            )
        ).firstMatch
        XCTAssertTrue(
            updatedCardIdentity.waitForExistence(timeout: 30),
            "The open owner HYPE Card should refresh to the newly saved profile identity."
        )
    }

    func testAthleteProfileEditsRemainAvailableAfterOfflineRelaunch() throws {
        try requireVisibility("public")
        continueAfterFailure = false

        let app = XCUIApplication()
        app.launch()
        openOwnerCard(in: app, visibility: "public")
        let initialEdit = app.buttons["native-hype-card-edit-athlete-details"]
        XCTAssertTrue(initialEdit.waitForExistence(timeout: 10))
        reveal(initialEdit, in: app)
        initialEdit.tap()
        let nameField = app.textFields["native-athlete-profile-name"]
        let teamField = app.textFields["native-athlete-profile-team"]
        XCTAssertTrue(nameField.waitForExistence(timeout: 10))
        XCTAssertTrue(teamField.waitForExistence(timeout: 10))
        let originalName = nameField.value as? String ?? ""
        let rawTeam = teamField.value as? String ?? ""
        let originalTeam = rawTeam == teamField.placeholderValue ? "" : rawTeam
        XCTAssertFalse(originalName.isEmpty)
        let updatedName = "Offline Profile \(UUID().uuidString.prefix(6))"
        let updatedTeam = "Offline Team \(UUID().uuidString.prefix(6))"
        reveal(app.buttons["native-athlete-profile-save"], in: app)
        app.terminate()

        app.launchArguments = ["--ui-testing-force-offline"]
        app.launch()
        openOwnerCard(in: app, visibility: "public")
        let edit = app.buttons["native-hype-card-edit-athlete-details"]
        XCTAssertTrue(edit.waitForExistence(timeout: 10))
        reveal(edit, in: app)
        edit.tap()
        let offlineName = app.textFields["native-athlete-profile-name"]
        let offlineTeam = app.textFields["native-athlete-profile-team"]
        XCTAssertTrue(offlineName.waitForExistence(timeout: 10))
        XCTAssertEqual(offlineName.value as? String, originalName)
        replaceText(in: offlineName, with: updatedName, in: app)
        replaceText(in: offlineTeam, with: updatedTeam, in: app)
        app.buttons["native-athlete-profile-save"].tap()

        XCTAssertTrue(
            app.descendants(matching: .any)["native-hype-card-athlete-profile-pending"]
                .waitForExistence(timeout: 15),
            "The saved local profile change should remain visible while offline."
        )
        app.terminate()

        app.launch()
        openOwnerCard(in: app, visibility: "public")
        let reopenEdit = app.buttons["native-hype-card-edit-athlete-details"]
        reveal(reopenEdit, in: app)
        reopenEdit.tap()
        let restoredName = app.textFields["native-athlete-profile-name"]
        XCTAssertTrue(restoredName.waitForExistence(timeout: 10))
        XCTAssertEqual(restoredName.value as? String, updatedName)
        XCTAssertEqual(app.textFields["native-athlete-profile-team"].value as? String, updatedTeam)
        XCTAssertTrue(app.descendants(matching: .any)["native-athlete-profile-pending"].exists)

        // Let the authenticated reconnect worker drain the edit, then restore
        // the dedicated test owner's original values.
        app.terminate()
        app.launchArguments = []
        app.launch()
        openOwnerCard(in: app, visibility: "public")
        let pending = app.descendants(matching: .any)["native-hype-card-athlete-profile-pending"]
        let synced = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: pending)
        XCTAssertEqual(XCTWaiter.wait(for: [synced], timeout: 60), .completed)
        let restoreEdit = app.buttons["native-hype-card-edit-athlete-details"]
        XCTAssertTrue(restoreEdit.waitForExistence(timeout: 10))
        reveal(restoreEdit, in: app)
        restoreEdit.tap()
        let restoreName = app.textFields["native-athlete-profile-name"]
        let restoreTeam = app.textFields["native-athlete-profile-team"]
        XCTAssertTrue(restoreName.waitForExistence(timeout: 10))
        replaceText(in: restoreName, with: originalName, in: app)
        replaceText(in: restoreTeam, with: originalTeam, in: app)
        app.buttons["native-athlete-profile-save"].tap()
        let editor = app.navigationBars["Athlete profile"]
        let dismissed = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: editor)
        XCTAssertEqual(XCTWaiter.wait(for: [dismissed], timeout: 30), .completed)
        app.terminate()
    }

    func testReopenedCardMergesRemoteOnlyAndLocallyEditedSettings() throws {
        try requireVisibility("public")
        continueAfterFailure = false

        let app = XCUIApplication()
        app.launchArguments = ["--ui-testing-hype-card-settings-conflict"]
        app.launch()
        openOwnerCard(in: app, visibility: "public")

        let eventsToggle = app.switches["native-hype-card-toggle-events"]
        XCTAssertTrue(eventsToggle.waitForExistence(timeout: 10))
        reveal(eventsToggle, in: app)
        guard let initialEvents = eventsToggle.value as? String,
              initialEvents == "0" || initialEvents == "1" else {
            XCTFail("The Event Cards setting should expose its current switch value.")
            app.terminate()
            return
        }
        let remoteEvents = initialEvents == "1" ? "0" : "1"

        let statsToggle = app.switches["native-hype-card-toggle-stats"]
        XCTAssertTrue(statsToggle.waitForExistence(timeout: 10))
        reveal(statsToggle, in: app)
        guard let initialStats = statsToggle.value as? String,
              initialStats == "0" || initialStats == "1" else {
            XCTFail("The stats setting should expose its current switch value.")
            app.terminate()
            return
        }
        let localStats = initialStats == "1" ? "0" : "1"
        XCTAssertFalse(app.textFields["native-hype-card-favorite-moment"].exists,
                       "HYPE Card settings should not show the removed Favorite moment field.")
        statsToggle.tap()
        let localSaveMessage = app.descendants(matching: .any).matching(
            NSPredicate(
                format: "identifier == %@ AND label CONTAINS[c] %@",
                "native-hype-card-settings-message",
                "saved on this iPhone"
            )
        ).firstMatch
        XCTAssertTrue(
            localSaveMessage.waitForExistence(timeout: 10),
            "The iPhone setting should be saved locally before the remote change."
        )

        let remoteChange = app.buttons["native-hype-card-simulate-remote-settings-change"]
        reveal(remoteChange, in: app)
        remoteChange.tap()
        XCTAssertTrue(
            app.staticTexts.matching(
                NSPredicate(format: "identifier == %@ AND label CONTAINS[c] %@",
                            "native-hype-card-settings-message", "Other-device settings change applied")
            ).firstMatch.waitForExistence(timeout: 30),
            "The independent authenticated update should change PIXL settings."
        )
        app.terminate()

        // Reopening fetches the newer server revision and rebases the saved
        // iPhone draft against it before presenting the editor.
        app.launchArguments = []
        app.launch()
        openOwnerCard(in: app, visibility: "public")
        XCTAssertFalse(app.textFields["native-hype-card-favorite-moment"].exists)
        let restoredStats = app.switches["native-hype-card-toggle-stats"]
        reveal(restoredStats, in: app)
        XCTAssertEqual(restoredStats.value as? String, localStats,
                       "The local iPhone setting should remain available for review.")
        let restoredEvents = app.switches["native-hype-card-toggle-events"]
        reveal(restoredEvents, in: app)
        XCTAssertEqual(
            restoredEvents.value as? String,
            remoteEvents,
            "A remote-only setting must merge into the iPhone draft."
        )
        let rebasedMessage = app.descendants(matching: .any).matching(
            NSPredicate(
                format: "identifier == %@ AND label CONTAINS[c] %@",
                "native-hype-card-settings-message",
                "Tap Save to sync them"
            )
        ).firstMatch
        XCTAssertTrue(rebasedMessage.waitForExistence(timeout: 10))

        let saveButton = app.buttons["native-hype-card-save-settings"]
        reveal(saveButton, in: app)
        saveButton.tap()
        let syncedMessage = app.descendants(matching: .any).matching(
            NSPredicate(
                format: "identifier == %@ AND label CONTAINS[c] %@",
                "native-hype-card-settings-message",
                "HYPE Card changes synced"
            )
        ).firstMatch
        XCTAssertTrue(
            syncedMessage.waitForExistence(timeout: 30),
            "Saving the recovered iPhone choice must retain remote-only settings."
        )
        XCTAssertEqual(restoredStats.value as? String, localStats)
        XCTAssertEqual(
            restoredEvents.value as? String,
            remoteEvents,
            "Saving the local conflict choice must not undo the remote-only setting."
        )

        // Restore the dedicated development owner's starting values so reruns
        // do not accumulate test settings.
        if initialStats != localStats {
            reveal(restoredStats, in: app)
            restoredStats.tap()
        }
        if initialEvents != remoteEvents {
            let finalEvents = app.switches["native-hype-card-toggle-events"]
            reveal(finalEvents, in: app)
            finalEvents.tap()
        }
        reveal(saveButton, in: app)
        saveButton.tap()
        let restoreDeadline = Date().addingTimeInterval(30)
        while saveButton.isEnabled && Date() < restoreDeadline {
            RunLoop.current.run(until: Date().addingTimeInterval(0.2))
        }
        XCTAssertFalse(
            saveButton.isEnabled,
            "The original development settings should be restored and synced."
        )
        app.terminate()
    }

    func testRevokedLinkCannotRestoreHiddenOwnerCardOffline() throws {
        try requireVisibility("hidden")
        continueAfterFailure = false

        let app = XCUIApplication()
        app.launch()
        openOwnerCard(in: app, visibility: "hidden")

        let statsToggle = app.switches["native-hype-card-toggle-stats"]
        XCTAssertTrue(statsToggle.waitForExistence(timeout: 10))
        for _ in 0..<15 where !statsToggle.isHittable { app.swipeUp() }
        guard let initialValue = statsToggle.value as? String,
              initialValue == "0" || initialValue == "1" else {
            XCTFail("The hidden card setting should expose its current switch value.")
            app.terminate()
            return
        }
        statsToggle.tap()
        let localSaveMessage = app.descendants(matching: .any).matching(
            NSPredicate(format: "identifier == %@ AND label CONTAINS[c] %@",
                        "native-hype-card-settings-message", "saved on this iPhone")
        ).firstMatch
        XCTAssertTrue(
            localSaveMessage.waitForExistence(timeout: 10),
            "The saved settings draft must exist before the link is revoked."
        )

        // This Debug-only route opens the real account-link screen in the same
        // installation. Preserve the local vault to simulate revocation from a
        // different device, then let the app discover it through its API.
        app.terminate()
        app.launchArguments = [
            "--ui-testing-account-link",
            "--ui-testing-preserve-offline-vault"
        ]
        app.launch()
        let disconnect = app.buttons["native-account-link-disconnect"]
        XCTAssertTrue(disconnect.waitForExistence(timeout: 30))
        disconnect.tap()
        let confirmDisconnect = app.buttons["Disconnect"]
        XCTAssertTrue(confirmDisconnect.waitForExistence(timeout: 10))
        confirmDisconnect.tap()
        XCTAssertTrue(
            app.buttons["Connect existing PIXL account"].waitForExistence(timeout: 20),
            "The server should confirm that the account link is revoked."
        )
        app.terminate()

        // The server-side unlink must be discovered by a fresh authenticated
        // schedule request before the old offline data is made inaccessible.
        app.launchArguments = []
        app.launch()
        XCTAssertTrue(
            app.buttons["dashboard-connection-action"].waitForExistence(timeout: 30),
            "The restored iPhone account must require an explicit PIXL reconnection."
        )
        app.terminate()

        // Keep the signed-in iPhone session but disable requests to PIXL. A
        // valid old continuation lease must not reopen the cached owner data.
        app.launchArguments = ["--ui-testing-force-offline"]
        app.launch()
        XCTAssertTrue(app.staticTexts["Connect to get ready"].waitForExistence(timeout: 30))
        XCTAssertFalse(app.buttons["dashboard-hype-card"].exists)
        XCTAssertFalse(app.descendants(matching: .any)["native-hype-card"].exists)
        XCTAssertFalse(app.descendants(matching: .any)["native-hype-card-private-preview"].exists)
        XCTAssertFalse(app.switches["native-hype-card-toggle-stats"].exists)
        XCTAssertFalse(app.descendants(matching: .any)["native-hype-card-owner-settings"].exists)
        app.terminate()
    }
}
