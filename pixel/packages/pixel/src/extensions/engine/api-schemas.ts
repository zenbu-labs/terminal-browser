import type { ApiSchemas } from "./validate";

export const API_SCHEMAS: ApiSchemas = {
  "functions": {
    "action.disable": [
      {
        "minimum": 0,
        "name": "tabId",
        "optional": true,
        "type": "integer"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "action.enable": [
      {
        "minimum": 0,
        "name": "tabId",
        "optional": true,
        "type": "integer"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "action.getBadgeBackgroundColor": [
      {
        "$ref": "action.TabDetails",
        "name": "details"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "action.getBadgeText": [
      {
        "$ref": "action.TabDetails",
        "name": "details"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "action.getBadgeTextColor": [
      {
        "$ref": "action.TabDetails",
        "name": "details"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "action.getPopup": [
      {
        "$ref": "action.TabDetails",
        "name": "details"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "action.getTitle": [
      {
        "$ref": "action.TabDetails",
        "name": "details"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "action.getUserSettings": [
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "action.isEnabled": [
      {
        "minimum": 0,
        "name": "tabId",
        "optional": true,
        "type": "integer"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "action.openPopup": [
      {
        "$ref": "action.OpenPopupOptions",
        "name": "options",
        "optional": true
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "action.setBadgeBackgroundColor": [
      {
        "name": "details",
        "properties": {
          "color": {
            "choices": [
              {
                "type": "string"
              },
              {
                "$ref": "extensionTypes.ColorArray"
              }
            ]
          },
          "tabId": {
            "minimum": 0,
            "optional": true,
            "type": "integer"
          }
        },
        "type": "object"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "action.setBadgeText": [
      {
        "name": "details",
        "properties": {
          "tabId": {
            "minimum": 0,
            "optional": true,
            "type": "integer"
          },
          "text": {
            "optional": true,
            "type": "string"
          }
        },
        "type": "object"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "action.setBadgeTextColor": [
      {
        "name": "details",
        "properties": {
          "color": {
            "choices": [
              {
                "type": "string"
              },
              {
                "$ref": "extensionTypes.ColorArray"
              }
            ]
          },
          "tabId": {
            "minimum": 0,
            "optional": true,
            "type": "integer"
          }
        },
        "type": "object"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "action.setIcon": [
      {
        "name": "details",
        "properties": {
          "imageData": {
            "choices": [
              {
                "$ref": "extensionTypes.ImageDataType"
              },
              {
                "additionalProperties": {
                  "type": "any"
                },
                "type": "object"
              }
            ],
            "optional": true
          },
          "path": {
            "choices": [
              {
                "type": "string"
              },
              {
                "additionalProperties": {
                  "type": "any"
                },
                "type": "object"
              }
            ],
            "optional": true
          },
          "tabId": {
            "minimum": 0,
            "optional": true,
            "type": "integer"
          }
        },
        "type": "object"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "action.setPopup": [
      {
        "name": "details",
        "properties": {
          "popup": {
            "type": "string"
          },
          "tabId": {
            "minimum": 0,
            "optional": true,
            "type": "integer"
          }
        },
        "type": "object"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "action.setTitle": [
      {
        "name": "details",
        "properties": {
          "tabId": {
            "minimum": 0,
            "optional": true,
            "type": "integer"
          },
          "title": {
            "type": "string"
          }
        },
        "type": "object"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "browsingData.remove": [
      {
        "$ref": "browsingData.RemovalOptions",
        "name": "options"
      },
      {
        "$ref": "browsingData.DataTypeSet",
        "name": "dataToRemove"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "browsingData.removeAppcache": [
      {
        "$ref": "browsingData.RemovalOptions",
        "name": "options"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "browsingData.removeCache": [
      {
        "$ref": "browsingData.RemovalOptions",
        "name": "options"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "browsingData.removeCacheStorage": [
      {
        "$ref": "browsingData.RemovalOptions",
        "name": "options"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "browsingData.removeCookies": [
      {
        "$ref": "browsingData.RemovalOptions",
        "name": "options"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "browsingData.removeDownloads": [
      {
        "$ref": "browsingData.RemovalOptions",
        "name": "options"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "browsingData.removeFileSystems": [
      {
        "$ref": "browsingData.RemovalOptions",
        "name": "options"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "browsingData.removeFormData": [
      {
        "$ref": "browsingData.RemovalOptions",
        "name": "options"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "browsingData.removeHistory": [
      {
        "$ref": "browsingData.RemovalOptions",
        "name": "options"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "browsingData.removeIndexedDB": [
      {
        "$ref": "browsingData.RemovalOptions",
        "name": "options"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "browsingData.removeLocalStorage": [
      {
        "$ref": "browsingData.RemovalOptions",
        "name": "options"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "browsingData.removePasswords": [
      {
        "$ref": "browsingData.RemovalOptions",
        "name": "options"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "browsingData.removePluginData": [
      {
        "$ref": "browsingData.RemovalOptions",
        "name": "options"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "browsingData.removeServiceWorkers": [
      {
        "$ref": "browsingData.RemovalOptions",
        "name": "options"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "browsingData.removeWebSQL": [
      {
        "$ref": "browsingData.RemovalOptions",
        "name": "options"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "browsingData.settings": [
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "commands.getAll": [
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "contextMenus.create": [
      {
        "$ref": "contextMenus.CreateProperties",
        "name": "createProperties"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "contextMenus.remove": [
      {
        "choices": [
          {
            "type": "integer"
          },
          {
            "type": "string"
          }
        ],
        "name": "menuItemId"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "contextMenus.removeAll": [
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "contextMenus.update": [
      {
        "choices": [
          {
            "type": "integer"
          },
          {
            "type": "string"
          }
        ],
        "name": "id"
      },
      {
        "name": "updateProperties",
        "preserveNull": true,
        "properties": {
          "checked": {
            "optional": true,
            "type": "boolean"
          },
          "contexts": {
            "items": {
              "$ref": "contextMenus.ContextType"
            },
            "minItems": 1,
            "optional": true,
            "type": "array"
          },
          "documentUrlPatterns": {
            "items": {
              "type": "string"
            },
            "optional": true,
            "type": "array"
          },
          "enabled": {
            "optional": true,
            "type": "boolean"
          },
          "onclick": {
            "optional": true,
            "type": "function"
          },
          "parentId": {
            "choices": [
              {
                "type": "integer"
              },
              {
                "type": "string"
              }
            ],
            "optional": true
          },
          "targetUrlPatterns": {
            "items": {
              "type": "string"
            },
            "optional": true,
            "type": "array"
          },
          "title": {
            "optional": true,
            "type": "string"
          },
          "type": {
            "$ref": "contextMenus.ItemType",
            "optional": true
          },
          "visible": {
            "optional": true,
            "type": "boolean"
          }
        },
        "type": "object"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "cookies.get": [
      {
        "$ref": "cookies.CookieDetails",
        "name": "details"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "cookies.getAll": [
      {
        "name": "details",
        "properties": {
          "domain": {
            "optional": true,
            "type": "string"
          },
          "name": {
            "optional": true,
            "type": "string"
          },
          "partitionKey": {
            "$ref": "cookies.CookiePartitionKey",
            "optional": true
          },
          "path": {
            "optional": true,
            "type": "string"
          },
          "secure": {
            "optional": true,
            "type": "boolean"
          },
          "session": {
            "optional": true,
            "type": "boolean"
          },
          "storeId": {
            "optional": true,
            "type": "string"
          },
          "url": {
            "optional": true,
            "type": "string"
          }
        },
        "type": "object"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "cookies.getAllCookieStores": [
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "cookies.remove": [
      {
        "$ref": "cookies.CookieDetails",
        "name": "details"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "cookies.set": [
      {
        "name": "details",
        "properties": {
          "domain": {
            "optional": true,
            "type": "string"
          },
          "expirationDate": {
            "optional": true,
            "type": "number"
          },
          "httpOnly": {
            "optional": true,
            "type": "boolean"
          },
          "name": {
            "optional": true,
            "type": "string"
          },
          "partitionKey": {
            "$ref": "cookies.CookiePartitionKey",
            "optional": true
          },
          "path": {
            "optional": true,
            "type": "string"
          },
          "sameSite": {
            "$ref": "cookies.SameSiteStatus",
            "optional": true
          },
          "secure": {
            "optional": true,
            "type": "boolean"
          },
          "storeId": {
            "optional": true,
            "type": "string"
          },
          "url": {
            "type": "string"
          },
          "value": {
            "optional": true,
            "type": "string"
          }
        },
        "type": "object"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "declarativeContent.addRules": [
      {
        "items": {
          "$ref": "declarativeContent.onPageChanged.Rule"
        },
        "name": "rules",
        "type": "array"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "declarativeContent.getRules": [
      {
        "items": {
          "type": "string"
        },
        "name": "ruleIdentifiers",
        "optional": true,
        "type": "array"
      },
      {
        "name": "callback",
        "optional": false,
        "type": "function"
      }
    ],
    "declarativeContent.removeRules": [
      {
        "items": {
          "type": "string"
        },
        "name": "ruleIdentifiers",
        "optional": true,
        "type": "array"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "extension.isAllowedFileSchemeAccess": [
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "extension.isAllowedIncognitoAccess": [
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "extension.setUpdateUrlData": [
      {
        "maxLength": 1024,
        "name": "data",
        "type": "string"
      }
    ],
    "identity.clearAllCachedAuthTokens": [
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "identity.getAccounts": [
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "identity.getAuthToken": [
      {
        "$ref": "identity.TokenDetails",
        "name": "details",
        "optional": true
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "identity.getProfileUserInfo": [
      {
        "$ref": "identity.ProfileDetails",
        "name": "details",
        "optional": true
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "identity.launchWebAuthFlow": [
      {
        "$ref": "identity.WebAuthFlowDetails",
        "name": "details"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "identity.removeCachedAuthToken": [
      {
        "$ref": "identity.InvalidTokenDetails",
        "name": "details"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "management.createAppShortcut": [
      {
        "name": "id",
        "type": "string"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "management.generateAppForLink": [
      {
        "name": "url",
        "type": "string"
      },
      {
        "name": "title",
        "type": "string"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "management.get": [
      {
        "name": "id",
        "type": "string"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "management.getAll": [
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "management.getPermissionWarningsById": [
      {
        "name": "id",
        "type": "string"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "management.getPermissionWarningsByManifest": [
      {
        "name": "manifestStr",
        "type": "string"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "management.getSelf": [
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "management.launchApp": [
      {
        "name": "id",
        "type": "string"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "management.setEnabled": [
      {
        "name": "id",
        "type": "string"
      },
      {
        "name": "enabled",
        "type": "boolean"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "management.setLaunchType": [
      {
        "name": "id",
        "type": "string"
      },
      {
        "$ref": "management.LaunchType",
        "name": "launchType"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "management.uninstall": [
      {
        "name": "id",
        "type": "string"
      },
      {
        "$ref": "management.UninstallOptions",
        "name": "options",
        "optional": true
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "management.uninstallSelf": [
      {
        "$ref": "management.UninstallOptions",
        "name": "options",
        "optional": true
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "notifications.clear": [
      {
        "name": "notificationId",
        "type": "string"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "notifications.create": [
      {
        "name": "notificationId",
        "optional": true,
        "type": "string"
      },
      {
        "$ref": "notifications.NotificationOptions",
        "name": "options"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "notifications.getAll": [
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "notifications.getPermissionLevel": [
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "notifications.update": [
      {
        "name": "notificationId",
        "type": "string"
      },
      {
        "$ref": "notifications.NotificationOptions",
        "name": "options"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "omnibox.sendSuggestions": [
      {
        "name": "requestId",
        "type": "integer"
      },
      {
        "items": {
          "$ref": "omnibox.SuggestResult"
        },
        "name": "suggestResults",
        "type": "array"
      }
    ],
    "omnibox.setDefaultSuggestion": [
      {
        "$ref": "omnibox.DefaultSuggestResult",
        "name": "suggestion"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "pageCapture.saveAsMHTML": [
      {
        "name": "details",
        "properties": {
          "tabId": {
            "minimum": 0,
            "type": "integer"
          }
        },
        "type": "object"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "permissions.contains": [
      {
        "$ref": "permissions.Permissions",
        "name": "permissions"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "permissions.getAll": [
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "runtime.getContexts": [
      {
        "$ref": "runtime.ContextFilter",
        "name": "filter"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "runtime.openOptionsPage": [
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "runtime.requestUpdateCheck": [
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "runtime.sendNativeMessage": [
      {
        "name": "application",
        "type": "string"
      },
      {
        "additionalProperties": {
          "type": "any"
        },
        "name": "message",
        "type": "object"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "runtime.setUninstallURL": [
      {
        "maxLength": 1023,
        "name": "url",
        "type": "string"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "search.query": [
      {
        "$ref": "search.QueryInfo",
        "name": "queryInfo"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "sidePanel.close": [
      {
        "$ref": "sidePanel.CloseOptions",
        "name": "options"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "sidePanel.getLayout": [
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "sidePanel.getOptions": [
      {
        "$ref": "sidePanel.GetPanelOptions",
        "name": "options"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "sidePanel.getPanelBehavior": [
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "sidePanel.open": [
      {
        "$ref": "sidePanel.OpenOptions",
        "name": "options"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "sidePanel.setOptions": [
      {
        "$ref": "sidePanel.PanelOptions",
        "name": "options"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "sidePanel.setPanelBehavior": [
      {
        "$ref": "sidePanel.PanelBehavior",
        "name": "behavior"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "tabGroups.get": [
      {
        "minimum": 0,
        "name": "groupId",
        "type": "integer"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "tabGroups.move": [
      {
        "minimum": 0,
        "name": "groupId",
        "type": "integer"
      },
      {
        "name": "moveProperties",
        "properties": {
          "index": {
            "minimum": -1,
            "type": "integer"
          },
          "windowId": {
            "minimum": -2,
            "optional": true,
            "type": "integer"
          }
        },
        "type": "object"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "tabGroups.query": [
      {
        "name": "queryInfo",
        "properties": {
          "collapsed": {
            "optional": true,
            "type": "boolean"
          },
          "color": {
            "$ref": "tabGroups.Color",
            "optional": true
          },
          "shared": {
            "optional": true,
            "type": "boolean"
          },
          "title": {
            "optional": true,
            "type": "string"
          },
          "windowId": {
            "minimum": -2,
            "optional": true,
            "type": "integer"
          }
        },
        "type": "object"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "tabGroups.update": [
      {
        "minimum": 0,
        "name": "groupId",
        "type": "integer"
      },
      {
        "name": "updateProperties",
        "properties": {
          "collapsed": {
            "optional": true,
            "type": "boolean"
          },
          "color": {
            "$ref": "tabGroups.Color",
            "optional": true
          },
          "title": {
            "optional": true,
            "type": "string"
          }
        },
        "type": "object"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "tabs.captureVisibleTab": [
      {
        "minimum": -2,
        "name": "windowId",
        "optional": true,
        "type": "integer"
      },
      {
        "$ref": "extensionTypes.ImageDetails",
        "name": "options",
        "optional": true
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "tabs.create": [
      {
        "name": "createProperties",
        "properties": {
          "active": {
            "optional": true,
            "type": "boolean"
          },
          "index": {
            "minimum": 0,
            "optional": true,
            "type": "integer"
          },
          "openerTabId": {
            "minimum": 0,
            "optional": true,
            "type": "integer"
          },
          "pinned": {
            "optional": true,
            "type": "boolean"
          },
          "selected": {
            "optional": true,
            "type": "boolean"
          },
          "url": {
            "optional": true,
            "type": "string"
          },
          "windowId": {
            "minimum": -2,
            "optional": true,
            "type": "integer"
          }
        },
        "type": "object"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "tabs.detectLanguage": [
      {
        "minimum": 0,
        "name": "tabId",
        "optional": true,
        "type": "integer"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "tabs.discard": [
      {
        "minimum": 0,
        "name": "tabId",
        "optional": true,
        "type": "integer"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "tabs.duplicate": [
      {
        "minimum": 0,
        "name": "tabId",
        "type": "integer"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "tabs.get": [
      {
        "minimum": 0,
        "name": "tabId",
        "type": "integer"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "tabs.getCurrent": [
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "tabs.getZoom": [
      {
        "minimum": 0,
        "name": "tabId",
        "optional": true,
        "type": "integer"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "tabs.getZoomSettings": [
      {
        "minimum": 0,
        "name": "tabId",
        "optional": true,
        "type": "integer"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "tabs.goBack": [
      {
        "minimum": 0,
        "name": "tabId",
        "optional": true,
        "type": "integer"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "tabs.goForward": [
      {
        "minimum": 0,
        "name": "tabId",
        "optional": true,
        "type": "integer"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "tabs.group": [
      {
        "name": "options",
        "properties": {
          "createProperties": {
            "optional": true,
            "properties": {
              "windowId": {
                "minimum": -2,
                "optional": true,
                "type": "integer"
              }
            },
            "type": "object"
          },
          "groupId": {
            "minimum": 0,
            "optional": true,
            "type": "integer"
          },
          "tabIds": {
            "choices": [
              {
                "minimum": 0,
                "type": "integer"
              },
              {
                "items": {
                  "minimum": 0,
                  "type": "integer"
                },
                "minItems": 1,
                "type": "array"
              }
            ]
          }
        },
        "type": "object"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "tabs.highlight": [
      {
        "name": "highlightInfo",
        "properties": {
          "tabs": {
            "choices": [
              {
                "items": {
                  "minimum": 0,
                  "type": "integer"
                },
                "type": "array"
              },
              {
                "type": "integer"
              }
            ]
          },
          "windowId": {
            "minimum": -2,
            "optional": true,
            "type": "integer"
          }
        },
        "type": "object"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "tabs.move": [
      {
        "choices": [
          {
            "minimum": 0,
            "type": "integer"
          },
          {
            "items": {
              "minimum": 0,
              "type": "integer"
            },
            "type": "array"
          }
        ],
        "name": "tabIds"
      },
      {
        "name": "moveProperties",
        "properties": {
          "index": {
            "minimum": -1,
            "type": "integer"
          },
          "windowId": {
            "minimum": -2,
            "optional": true,
            "type": "integer"
          }
        },
        "type": "object"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "tabs.query": [
      {
        "name": "queryInfo",
        "properties": {
          "active": {
            "optional": true,
            "type": "boolean"
          },
          "audible": {
            "optional": true,
            "type": "boolean"
          },
          "autoDiscardable": {
            "optional": true,
            "type": "boolean"
          },
          "currentWindow": {
            "optional": true,
            "type": "boolean"
          },
          "discarded": {
            "optional": true,
            "type": "boolean"
          },
          "frozen": {
            "optional": true,
            "type": "boolean"
          },
          "groupId": {
            "minimum": -1,
            "optional": true,
            "type": "integer"
          },
          "highlighted": {
            "optional": true,
            "type": "boolean"
          },
          "index": {
            "minimum": 0,
            "optional": true,
            "type": "integer"
          },
          "lastFocusedWindow": {
            "optional": true,
            "type": "boolean"
          },
          "muted": {
            "optional": true,
            "type": "boolean"
          },
          "pinned": {
            "optional": true,
            "type": "boolean"
          },
          "splitViewId": {
            "minimum": -1,
            "optional": true,
            "type": "integer"
          },
          "status": {
            "$ref": "tabs.TabStatus",
            "optional": true
          },
          "title": {
            "optional": true,
            "type": "string"
          },
          "url": {
            "choices": [
              {
                "type": "string"
              },
              {
                "items": {
                  "type": "string"
                },
                "type": "array"
              }
            ],
            "optional": true
          },
          "windowId": {
            "minimum": -2,
            "optional": true,
            "type": "integer"
          },
          "windowType": {
            "$ref": "tabs.WindowType",
            "optional": true
          }
        },
        "type": "object"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "tabs.reload": [
      {
        "minimum": 0,
        "name": "tabId",
        "optional": true,
        "type": "integer"
      },
      {
        "name": "reloadProperties",
        "optional": true,
        "properties": {
          "bypassCache": {
            "optional": true,
            "type": "boolean"
          }
        },
        "type": "object"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "tabs.remove": [
      {
        "choices": [
          {
            "minimum": 0,
            "type": "integer"
          },
          {
            "items": {
              "minimum": 0,
              "type": "integer"
            },
            "type": "array"
          }
        ],
        "name": "tabIds"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "tabs.setZoom": [
      {
        "minimum": 0,
        "name": "tabId",
        "optional": true,
        "type": "integer"
      },
      {
        "name": "zoomFactor",
        "type": "number"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "tabs.ungroup": [
      {
        "choices": [
          {
            "minimum": 0,
            "type": "integer"
          },
          {
            "items": {
              "minimum": 0,
              "type": "integer"
            },
            "minItems": 1,
            "type": "array"
          }
        ],
        "name": "tabIds"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "tabs.update": [
      {
        "minimum": 0,
        "name": "tabId",
        "optional": true,
        "type": "integer"
      },
      {
        "name": "updateProperties",
        "properties": {
          "active": {
            "optional": true,
            "type": "boolean"
          },
          "autoDiscardable": {
            "optional": true,
            "type": "boolean"
          },
          "highlighted": {
            "optional": true,
            "type": "boolean"
          },
          "muted": {
            "optional": true,
            "type": "boolean"
          },
          "openerTabId": {
            "minimum": 0,
            "optional": true,
            "type": "integer"
          },
          "pinned": {
            "optional": true,
            "type": "boolean"
          },
          "selected": {
            "optional": true,
            "type": "boolean"
          },
          "url": {
            "optional": true,
            "type": "string"
          }
        },
        "type": "object"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "topSites.get": [
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "tts.getVoices": [
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "tts.isSpeaking": [
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "tts.pause": [],
    "tts.resume": [],
    "tts.speak": [
      {
        "name": "utterance",
        "type": "string"
      },
      {
        "$ref": "tts.TtsOptions",
        "name": "options",
        "optional": true
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "tts.stop": [],
    "ttsEngine.sendTtsAudio": [
      {
        "name": "requestId",
        "type": "integer"
      },
      {
        "$ref": "ttsEngine.AudioBuffer",
        "name": "audio"
      }
    ],
    "ttsEngine.sendTtsEvent": [
      {
        "name": "requestId",
        "type": "integer"
      },
      {
        "$ref": "tts.TtsEvent",
        "name": "event"
      }
    ],
    "ttsEngine.updateLanguage": [
      {
        "$ref": "ttsEngine.LanguageStatus",
        "name": "status"
      }
    ],
    "ttsEngine.updateVoices": [
      {
        "items": {
          "$ref": "tts.TtsVoice"
        },
        "name": "voices",
        "type": "array"
      }
    ],
    "webNavigation.getAllFrames": [
      {
        "name": "details",
        "properties": {
          "tabId": {
            "minimum": 0,
            "type": "integer"
          }
        },
        "type": "object"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "webNavigation.getFrame": [
      {
        "name": "details",
        "properties": {
          "documentId": {
            "optional": true,
            "type": "string"
          },
          "frameId": {
            "minimum": 0,
            "optional": true,
            "type": "integer"
          },
          "processId": {
            "optional": true,
            "type": "integer"
          },
          "tabId": {
            "minimum": 0,
            "optional": true,
            "type": "integer"
          }
        },
        "type": "object"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "windows.create": [
      {
        "name": "createData",
        "optional": true,
        "properties": {
          "focused": {
            "optional": true,
            "type": "boolean"
          },
          "height": {
            "minimum": 0,
            "optional": true,
            "type": "integer"
          },
          "incognito": {
            "optional": true,
            "type": "boolean"
          },
          "left": {
            "optional": true,
            "type": "integer"
          },
          "setSelfAsOpener": {
            "optional": true,
            "type": "boolean"
          },
          "state": {
            "$ref": "windows.WindowState",
            "optional": true
          },
          "tabId": {
            "minimum": 0,
            "optional": true,
            "type": "integer"
          },
          "top": {
            "optional": true,
            "type": "integer"
          },
          "type": {
            "$ref": "windows.CreateType",
            "optional": true
          },
          "url": {
            "choices": [
              {
                "type": "string"
              },
              {
                "items": {
                  "type": "string"
                },
                "type": "array"
              }
            ],
            "optional": true
          },
          "width": {
            "minimum": 0,
            "optional": true,
            "type": "integer"
          }
        },
        "type": "object"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "windows.get": [
      {
        "minimum": -2,
        "name": "windowId",
        "type": "integer"
      },
      {
        "$ref": "windows.QueryOptions",
        "name": "queryOptions",
        "optional": true
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "windows.getAll": [
      {
        "$ref": "windows.QueryOptions",
        "name": "queryOptions",
        "optional": true
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "windows.getCurrent": [
      {
        "$ref": "windows.QueryOptions",
        "name": "queryOptions",
        "optional": true
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "windows.getLastFocused": [
      {
        "$ref": "windows.QueryOptions",
        "name": "queryOptions",
        "optional": true
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "windows.remove": [
      {
        "minimum": 0,
        "name": "windowId",
        "type": "integer"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ],
    "windows.update": [
      {
        "minimum": -2,
        "name": "windowId",
        "type": "integer"
      },
      {
        "name": "updateInfo",
        "properties": {
          "drawAttention": {
            "optional": true,
            "type": "boolean"
          },
          "focused": {
            "optional": true,
            "type": "boolean"
          },
          "height": {
            "minimum": 0,
            "optional": true,
            "type": "integer"
          },
          "left": {
            "optional": true,
            "type": "integer"
          },
          "state": {
            "$ref": "windows.WindowState",
            "optional": true
          },
          "top": {
            "optional": true,
            "type": "integer"
          },
          "width": {
            "minimum": 0,
            "optional": true,
            "type": "integer"
          }
        },
        "type": "object"
      },
      {
        "name": "callback",
        "optional": true,
        "type": "function"
      }
    ]
  },
  "types": {
    "action.OpenPopupOptions": {
      "properties": {
        "windowId": {
          "optional": true,
          "type": "integer"
        }
      },
      "type": "object"
    },
    "action.TabDetails": {
      "properties": {
        "tabId": {
          "minimum": 0,
          "optional": true,
          "type": "integer"
        }
      },
      "type": "object"
    },
    "browsingData.DataTypeSet": {
      "properties": {
        "appcache": {
          "optional": true,
          "type": "boolean"
        },
        "cache": {
          "optional": true,
          "type": "boolean"
        },
        "cacheStorage": {
          "optional": true,
          "type": "boolean"
        },
        "cookies": {
          "optional": true,
          "type": "boolean"
        },
        "downloads": {
          "optional": true,
          "type": "boolean"
        },
        "fileSystems": {
          "optional": true,
          "type": "boolean"
        },
        "formData": {
          "optional": true,
          "type": "boolean"
        },
        "history": {
          "optional": true,
          "type": "boolean"
        },
        "indexedDB": {
          "optional": true,
          "type": "boolean"
        },
        "localStorage": {
          "optional": true,
          "type": "boolean"
        },
        "passwords": {
          "optional": true,
          "type": "boolean"
        },
        "pluginData": {
          "optional": true,
          "type": "boolean"
        },
        "serverBoundCertificates": {
          "optional": true,
          "type": "boolean"
        },
        "serviceWorkers": {
          "optional": true,
          "type": "boolean"
        },
        "webSQL": {
          "optional": true,
          "type": "boolean"
        }
      },
      "type": "object"
    },
    "browsingData.RemovalOptions": {
      "properties": {
        "excludeOrigins": {
          "items": {
            "type": "string"
          },
          "optional": true,
          "type": "array"
        },
        "originTypes": {
          "optional": true,
          "properties": {
            "extension": {
              "optional": true,
              "type": "boolean"
            },
            "protectedWeb": {
              "optional": true,
              "type": "boolean"
            },
            "unprotectedWeb": {
              "optional": true,
              "type": "boolean"
            }
          },
          "type": "object"
        },
        "origins": {
          "items": {
            "type": "string"
          },
          "minItems": 1,
          "optional": true,
          "type": "array"
        },
        "since": {
          "optional": true,
          "type": "number"
        }
      },
      "type": "object"
    },
    "contextMenus.ContextType": {
      "enum": [
        "all",
        "page",
        "frame",
        "selection",
        "link",
        "editable",
        "image",
        "video",
        "audio",
        "launcher",
        "browser_action",
        "page_action",
        "action",
        "tab"
      ],
      "type": "string"
    },
    "contextMenus.CreateProperties": {
      "properties": {
        "checked": {
          "optional": true,
          "type": "boolean"
        },
        "contexts": {
          "items": {
            "$ref": "contextMenus.ContextType"
          },
          "minItems": 1,
          "optional": true,
          "type": "array"
        },
        "documentUrlPatterns": {
          "items": {
            "type": "string"
          },
          "optional": true,
          "type": "array"
        },
        "enabled": {
          "optional": true,
          "type": "boolean"
        },
        "id": {
          "optional": true,
          "type": "string"
        },
        "onclick": {
          "optional": true,
          "type": "function"
        },
        "parentId": {
          "choices": [
            {
              "type": "integer"
            },
            {
              "type": "string"
            }
          ],
          "optional": true
        },
        "targetUrlPatterns": {
          "items": {
            "type": "string"
          },
          "optional": true,
          "type": "array"
        },
        "title": {
          "optional": true,
          "type": "string"
        },
        "type": {
          "$ref": "contextMenus.ItemType",
          "optional": true
        },
        "visible": {
          "optional": true,
          "type": "boolean"
        }
      },
      "type": "object"
    },
    "contextMenus.ItemType": {
      "enum": [
        "normal",
        "checkbox",
        "radio",
        "separator"
      ],
      "type": "string"
    },
    "cookies.CookieDetails": {
      "properties": {
        "name": {
          "type": "string"
        },
        "partitionKey": {
          "$ref": "cookies.CookiePartitionKey",
          "optional": true
        },
        "storeId": {
          "optional": true,
          "type": "string"
        },
        "url": {
          "type": "string"
        }
      },
      "type": "object"
    },
    "cookies.CookiePartitionKey": {
      "properties": {
        "hasCrossSiteAncestor": {
          "optional": true,
          "type": "boolean"
        },
        "topLevelSite": {
          "optional": true,
          "type": "string"
        }
      },
      "type": "object"
    },
    "cookies.FrameDetails": {
      "properties": {
        "documentId": {
          "optional": true,
          "type": "string"
        },
        "frameId": {
          "optional": true,
          "type": "integer"
        },
        "tabId": {
          "optional": true,
          "type": "integer"
        }
      },
      "type": "object"
    },
    "cookies.SameSiteStatus": {
      "enum": [
        "no_restriction",
        "lax",
        "strict",
        "unspecified"
      ],
      "type": "string"
    },
    "declarativeContent.ImageDataType": {
      "additionalProperties": {
        "type": "any"
      },
      "isInstanceOf": "ImageData",
      "type": "binary"
    },
    "declarativeContent.PageStateMatcher": {
      "properties": {
        "css": {
          "items": {
            "type": "string"
          },
          "optional": true,
          "type": "array"
        },
        "instanceType": {
          "$ref": "declarativeContent.PageStateMatcherInstanceType"
        },
        "isBookmarked": {
          "optional": true,
          "type": "boolean"
        },
        "pageUrl": {
          "$ref": "events.UrlFilter",
          "optional": true
        }
      },
      "type": "object"
    },
    "declarativeContent.PageStateMatcherInstanceType": {
      "enum": [
        "declarativeContent.PageStateMatcher"
      ],
      "type": "string"
    },
    "declarativeContent.RequestContentScript": {
      "properties": {
        "allFrames": {
          "optional": true,
          "type": "boolean"
        },
        "css": {
          "items": {
            "type": "string"
          },
          "optional": true,
          "type": "array"
        },
        "instanceType": {
          "$ref": "declarativeContent.RequestContentScriptInstanceType"
        },
        "js": {
          "items": {
            "type": "string"
          },
          "optional": true,
          "type": "array"
        },
        "matchAboutBlank": {
          "optional": true,
          "type": "boolean"
        }
      },
      "type": "object"
    },
    "declarativeContent.RequestContentScriptInstanceType": {
      "enum": [
        "declarativeContent.RequestContentScript"
      ],
      "type": "string"
    },
    "declarativeContent.SetIcon": {
      "properties": {
        "imageData": {
          "choices": [
            {
              "$ref": "declarativeContent.ImageDataType"
            },
            {
              "additionalProperties": {
                "type": "any"
              },
              "type": "object"
            }
          ],
          "optional": true
        },
        "instanceType": {
          "$ref": "declarativeContent.SetIconInstanceType"
        }
      },
      "type": "object"
    },
    "declarativeContent.SetIconInstanceType": {
      "enum": [
        "declarativeContent.SetIcon"
      ],
      "type": "string"
    },
    "declarativeContent.ShowAction": {
      "properties": {
        "instanceType": {
          "$ref": "declarativeContent.ShowActionInstanceType"
        }
      },
      "type": "object"
    },
    "declarativeContent.ShowActionInstanceType": {
      "enum": [
        "declarativeContent.ShowAction"
      ],
      "type": "string"
    },
    "declarativeContent.ShowPageAction": {
      "properties": {
        "instanceType": {
          "$ref": "declarativeContent.ShowPageActionInstanceType"
        }
      },
      "type": "object"
    },
    "declarativeContent.ShowPageActionInstanceType": {
      "enum": [
        "declarativeContent.ShowPageAction"
      ],
      "type": "string"
    },
    "declarativeContent.onPageChanged.Rule": {
      "properties": {
        "actions": {
          "items": {
            "choices": [
              {
                "$ref": "declarativeContent.RequestContentScript"
              },
              {
                "$ref": "declarativeContent.SetIcon"
              },
              {
                "$ref": "declarativeContent.ShowPageAction"
              },
              {
                "$ref": "declarativeContent.ShowAction"
              }
            ]
          },
          "type": "array"
        },
        "conditions": {
          "items": {
            "choices": [
              {
                "$ref": "declarativeContent.PageStateMatcher"
              }
            ]
          },
          "type": "array"
        },
        "id": {
          "optional": true,
          "type": "string"
        },
        "priority": {
          "optional": true,
          "type": "integer"
        },
        "tags": {
          "items": {
            "type": "string"
          },
          "optional": true,
          "type": "array"
        }
      },
      "type": "object"
    },
    "events.UrlFilter": {
      "properties": {
        "cidrBlocks": {
          "items": {
            "type": "string"
          },
          "optional": true,
          "type": "array"
        },
        "hostContains": {
          "optional": true,
          "type": "string"
        },
        "hostEquals": {
          "optional": true,
          "type": "string"
        },
        "hostPrefix": {
          "optional": true,
          "type": "string"
        },
        "hostSuffix": {
          "optional": true,
          "type": "string"
        },
        "originAndPathMatches": {
          "optional": true,
          "type": "string"
        },
        "pathContains": {
          "optional": true,
          "type": "string"
        },
        "pathEquals": {
          "optional": true,
          "type": "string"
        },
        "pathPrefix": {
          "optional": true,
          "type": "string"
        },
        "pathSuffix": {
          "optional": true,
          "type": "string"
        },
        "ports": {
          "items": {
            "choices": [
              {
                "type": "integer"
              },
              {
                "items": {
                  "type": "integer"
                },
                "type": "array"
              }
            ]
          },
          "optional": true,
          "type": "array"
        },
        "queryContains": {
          "optional": true,
          "type": "string"
        },
        "queryEquals": {
          "optional": true,
          "type": "string"
        },
        "queryPrefix": {
          "optional": true,
          "type": "string"
        },
        "querySuffix": {
          "optional": true,
          "type": "string"
        },
        "schemes": {
          "items": {
            "type": "string"
          },
          "optional": true,
          "type": "array"
        },
        "urlContains": {
          "optional": true,
          "type": "string"
        },
        "urlEquals": {
          "optional": true,
          "type": "string"
        },
        "urlMatches": {
          "optional": true,
          "type": "string"
        },
        "urlPrefix": {
          "optional": true,
          "type": "string"
        },
        "urlSuffix": {
          "optional": true,
          "type": "string"
        }
      },
      "type": "object"
    },
    "extensionTypes.ColorArray": {
      "items": {
        "maximum": 255,
        "minimum": 0,
        "type": "integer"
      },
      "maxItems": 4,
      "minItems": 4,
      "type": "array"
    },
    "extensionTypes.ImageDataType": {
      "additionalProperties": {
        "type": "any"
      },
      "isInstanceOf": "ImageData",
      "type": "object"
    },
    "extensionTypes.ImageDetails": {
      "properties": {
        "format": {
          "$ref": "extensionTypes.ImageFormat",
          "optional": true
        },
        "quality": {
          "maximum": 100,
          "minimum": 0,
          "optional": true,
          "type": "integer"
        },
        "rect": {
          "$ref": "extensionTypes.Rect",
          "optional": true
        },
        "scale": {
          "minimum": 0,
          "optional": true,
          "type": "number"
        }
      },
      "type": "object"
    },
    "extensionTypes.ImageFormat": {
      "enum": [
        "jpeg",
        "png"
      ],
      "type": "string"
    },
    "extensionTypes.Rect": {
      "properties": {
        "height": {
          "minimum": 0,
          "type": "integer"
        },
        "width": {
          "minimum": 0,
          "type": "integer"
        },
        "x": {
          "minimum": 0,
          "type": "integer"
        },
        "y": {
          "minimum": 0,
          "type": "integer"
        }
      },
      "type": "object"
    },
    "identity.AccountInfo": {
      "properties": {
        "id": {
          "name": "id",
          "type": "string"
        }
      },
      "type": "object"
    },
    "identity.AccountStatus": {
      "enum": [
        "SYNC",
        "ANY"
      ],
      "type": "string"
    },
    "identity.InvalidTokenDetails": {
      "properties": {
        "token": {
          "name": "token",
          "type": "string"
        }
      },
      "type": "object"
    },
    "identity.ProfileDetails": {
      "properties": {
        "accountStatus": {
          "$ref": "identity.AccountStatus",
          "name": "accountStatus",
          "optional": true
        }
      },
      "type": "object"
    },
    "identity.TokenDetails": {
      "properties": {
        "account": {
          "$ref": "identity.AccountInfo",
          "name": "account",
          "optional": true
        },
        "enableGranularPermissions": {
          "name": "enableGranularPermissions",
          "optional": true,
          "type": "boolean"
        },
        "interactive": {
          "name": "interactive",
          "optional": true,
          "type": "boolean"
        },
        "scopes": {
          "items": {
            "type": "string"
          },
          "name": "scopes",
          "optional": true,
          "type": "array"
        }
      },
      "type": "object"
    },
    "identity.WebAuthFlowDetails": {
      "properties": {
        "abortOnLoadForNonInteractive": {
          "name": "abortOnLoadForNonInteractive",
          "optional": true,
          "type": "boolean"
        },
        "interactive": {
          "name": "interactive",
          "optional": true,
          "type": "boolean"
        },
        "timeoutMsForNonInteractive": {
          "name": "timeoutMsForNonInteractive",
          "optional": true,
          "type": "integer"
        },
        "url": {
          "name": "url",
          "type": "string"
        }
      },
      "type": "object"
    },
    "management.LaunchType": {
      "enum": [
        "OPEN_AS_REGULAR_TAB",
        "OPEN_AS_PINNED_TAB",
        "OPEN_AS_WINDOW",
        "OPEN_FULL_SCREEN"
      ],
      "type": "string"
    },
    "management.UninstallOptions": {
      "properties": {
        "showConfirmDialog": {
          "optional": true,
          "type": "boolean"
        }
      },
      "type": "object"
    },
    "notifications.NotificationBitmap": {
      "properties": {
        "data": {
          "isInstanceOf": "ArrayBuffer",
          "name": "data",
          "optional": true,
          "type": "binary"
        },
        "height": {
          "name": "height",
          "type": "integer"
        },
        "width": {
          "name": "width",
          "type": "integer"
        }
      },
      "type": "object"
    },
    "notifications.NotificationButton": {
      "properties": {
        "iconBitmap": {
          "$ref": "notifications.NotificationBitmap",
          "name": "iconBitmap",
          "optional": true
        },
        "iconUrl": {
          "name": "iconUrl",
          "optional": true,
          "type": "string"
        },
        "title": {
          "name": "title",
          "type": "string"
        }
      },
      "type": "object"
    },
    "notifications.NotificationItem": {
      "properties": {
        "message": {
          "name": "message",
          "type": "string"
        },
        "title": {
          "name": "title",
          "type": "string"
        }
      },
      "type": "object"
    },
    "notifications.NotificationOptions": {
      "properties": {
        "appIconMaskBitmap": {
          "$ref": "notifications.NotificationBitmap",
          "name": "appIconMaskBitmap",
          "optional": true
        },
        "appIconMaskUrl": {
          "name": "appIconMaskUrl",
          "optional": true,
          "type": "string"
        },
        "buttons": {
          "items": {
            "$ref": "notifications.NotificationButton"
          },
          "name": "buttons",
          "optional": true,
          "type": "array"
        },
        "contextMessage": {
          "name": "contextMessage",
          "optional": true,
          "type": "string"
        },
        "eventTime": {
          "name": "eventTime",
          "optional": true,
          "type": "number"
        },
        "expandedMessage": {
          "name": "expandedMessage",
          "optional": true,
          "type": "string"
        },
        "iconBitmap": {
          "$ref": "notifications.NotificationBitmap",
          "name": "iconBitmap",
          "optional": true
        },
        "iconUrl": {
          "name": "iconUrl",
          "optional": true,
          "type": "string"
        },
        "imageBitmap": {
          "$ref": "notifications.NotificationBitmap",
          "name": "imageBitmap",
          "optional": true
        },
        "imageUrl": {
          "name": "imageUrl",
          "optional": true,
          "type": "string"
        },
        "isClickable": {
          "name": "isClickable",
          "optional": true,
          "type": "boolean"
        },
        "items": {
          "items": {
            "$ref": "notifications.NotificationItem"
          },
          "name": "items",
          "optional": true,
          "type": "array"
        },
        "message": {
          "name": "message",
          "optional": true,
          "type": "string"
        },
        "priority": {
          "name": "priority",
          "optional": true,
          "type": "integer"
        },
        "progress": {
          "name": "progress",
          "optional": true,
          "type": "integer"
        },
        "requireInteraction": {
          "name": "requireInteraction",
          "optional": true,
          "type": "boolean"
        },
        "silent": {
          "name": "silent",
          "optional": true,
          "type": "boolean"
        },
        "title": {
          "name": "title",
          "optional": true,
          "type": "string"
        },
        "type": {
          "$ref": "notifications.TemplateType",
          "name": "type",
          "optional": true
        }
      },
      "type": "object"
    },
    "notifications.TemplateType": {
      "enum": [
        "basic",
        "image",
        "list",
        "progress"
      ],
      "type": "string"
    },
    "omnibox.Action": {
      "properties": {
        "icon": {
          "additionalProperties": {
            "type": "any"
          },
          "optional": true,
          "type": "object"
        },
        "label": {
          "minLength": 1,
          "type": "string"
        },
        "name": {
          "minLength": 1,
          "type": "string"
        },
        "tooltipText": {
          "minLength": 1,
          "type": "string"
        }
      },
      "type": "object"
    },
    "omnibox.DefaultSuggestResult": {
      "properties": {
        "description": {
          "minLength": 1,
          "type": "string"
        },
        "descriptionStyles": {
          "items": {
            "$ref": "omnibox.MatchClassification",
            "name": "matchClassification"
          },
          "optional": true,
          "type": "array"
        }
      },
      "type": "object"
    },
    "omnibox.DescriptionStyleType": {
      "enum": [
        "url",
        "match",
        "dim"
      ],
      "type": "string"
    },
    "omnibox.MatchClassification": {
      "properties": {
        "length": {
          "optional": true,
          "type": "integer"
        },
        "offset": {
          "type": "integer"
        },
        "type": {
          "$ref": "omnibox.DescriptionStyleType"
        }
      },
      "type": "object"
    },
    "omnibox.SuggestResult": {
      "properties": {
        "actions": {
          "items": {
            "$ref": "omnibox.Action"
          },
          "optional": true,
          "type": "array"
        },
        "content": {
          "minLength": 1,
          "type": "string"
        },
        "deletable": {
          "optional": true,
          "type": "boolean"
        },
        "description": {
          "minLength": 1,
          "type": "string"
        },
        "descriptionStyles": {
          "items": {
            "$ref": "omnibox.MatchClassification",
            "name": "matchClassification"
          },
          "optional": true,
          "type": "array"
        },
        "iconUrl": {
          "optional": true,
          "type": "string"
        }
      },
      "type": "object"
    },
    "permissions.Permissions": {
      "properties": {
        "origins": {
          "items": {
            "type": "string"
          },
          "optional": true,
          "type": "array"
        },
        "permissions": {
          "items": {
            "type": "string"
          },
          "optional": true,
          "type": "array"
        }
      },
      "type": "object"
    },
    "runtime.ContextFilter": {
      "properties": {
        "contextIds": {
          "items": {
            "type": "string"
          },
          "optional": true,
          "type": "array"
        },
        "contextTypes": {
          "items": {
            "$ref": "runtime.ContextType"
          },
          "optional": true,
          "type": "array"
        },
        "documentIds": {
          "items": {
            "type": "string"
          },
          "optional": true,
          "type": "array"
        },
        "documentOrigins": {
          "items": {
            "type": "string"
          },
          "optional": true,
          "type": "array"
        },
        "documentUrls": {
          "items": {
            "type": "string"
          },
          "optional": true,
          "type": "array"
        },
        "frameIds": {
          "items": {
            "type": "integer"
          },
          "optional": true,
          "type": "array"
        },
        "incognito": {
          "optional": true,
          "type": "boolean"
        },
        "tabIds": {
          "items": {
            "type": "integer"
          },
          "optional": true,
          "type": "array"
        },
        "windowIds": {
          "items": {
            "type": "integer"
          },
          "optional": true,
          "type": "array"
        }
      },
      "type": "object"
    },
    "runtime.ContextType": {
      "enum": [
        "TAB",
        "POPUP",
        "BACKGROUND",
        "OFFSCREEN_DOCUMENT",
        "SIDE_PANEL",
        "DEVELOPER_TOOLS"
      ],
      "type": "string"
    },
    "search.Disposition": {
      "enum": [
        "CURRENT_TAB",
        "NEW_TAB",
        "NEW_WINDOW"
      ],
      "type": "string"
    },
    "search.QueryInfo": {
      "properties": {
        "disposition": {
          "$ref": "search.Disposition",
          "name": "disposition",
          "optional": true
        },
        "tabId": {
          "name": "tabId",
          "optional": true,
          "type": "integer"
        },
        "text": {
          "name": "text",
          "type": "string"
        }
      },
      "type": "object"
    },
    "sidePanel.CloseOptions": {
      "properties": {
        "tabId": {
          "name": "tabId",
          "optional": true,
          "type": "integer"
        },
        "windowId": {
          "name": "windowId",
          "optional": true,
          "type": "integer"
        }
      },
      "type": "object"
    },
    "sidePanel.GetPanelOptions": {
      "properties": {
        "tabId": {
          "name": "tabId",
          "optional": true,
          "type": "integer"
        }
      },
      "type": "object"
    },
    "sidePanel.OpenOptions": {
      "properties": {
        "tabId": {
          "name": "tabId",
          "optional": true,
          "type": "integer"
        },
        "windowId": {
          "name": "windowId",
          "optional": true,
          "type": "integer"
        }
      },
      "type": "object"
    },
    "sidePanel.PanelBehavior": {
      "properties": {
        "openPanelOnActionClick": {
          "name": "openPanelOnActionClick",
          "optional": true,
          "type": "boolean"
        }
      },
      "type": "object"
    },
    "sidePanel.PanelOptions": {
      "properties": {
        "enabled": {
          "name": "enabled",
          "optional": true,
          "type": "boolean"
        },
        "path": {
          "name": "path",
          "optional": true,
          "type": "string"
        },
        "tabId": {
          "name": "tabId",
          "optional": true,
          "type": "integer"
        }
      },
      "type": "object"
    },
    "tabGroups.Color": {
      "enum": [
        "grey",
        "blue",
        "red",
        "yellow",
        "green",
        "pink",
        "purple",
        "cyan",
        "orange"
      ],
      "type": "string"
    },
    "tabs.TabStatus": {
      "enum": [
        "unloaded",
        "loading",
        "complete"
      ],
      "type": "string"
    },
    "tabs.WindowType": {
      "enum": [
        "normal",
        "popup",
        "panel",
        "app",
        "devtools",
        "custom-tab"
      ],
      "type": "string"
    },
    "tts.EventType": {
      "enum": [
        "start",
        "end",
        "word",
        "sentence",
        "marker",
        "interrupted",
        "cancelled",
        "error",
        "pause",
        "resume"
      ],
      "type": "string"
    },
    "tts.TtsEvent": {
      "properties": {
        "charIndex": {
          "optional": true,
          "type": "integer"
        },
        "errorMessage": {
          "optional": true,
          "type": "string"
        },
        "isFinalEvent": {
          "optional": true,
          "type": "boolean"
        },
        "length": {
          "optional": true,
          "type": "integer"
        },
        "srcId": {
          "optional": true,
          "type": "number"
        },
        "type": {
          "$ref": "tts.EventType"
        }
      },
      "type": "object"
    },
    "tts.TtsOptions": {
      "properties": {
        "desiredEventTypes": {
          "items": {
            "type": "string"
          },
          "optional": true,
          "type": "array"
        },
        "enqueue": {
          "optional": true,
          "type": "boolean"
        },
        "extensionId": {
          "optional": true,
          "type": "string"
        },
        "gender": {
          "$ref": "tts.VoiceGender",
          "optional": true
        },
        "lang": {
          "optional": true,
          "type": "string"
        },
        "onEvent": {
          "optional": true,
          "type": "function"
        },
        "pitch": {
          "maximum": 2,
          "minimum": 0,
          "optional": true,
          "type": "number"
        },
        "rate": {
          "maximum": 10,
          "minimum": 0.1,
          "optional": true,
          "type": "number"
        },
        "requiredEventTypes": {
          "items": {
            "type": "string"
          },
          "optional": true,
          "type": "array"
        },
        "voiceName": {
          "optional": true,
          "type": "string"
        },
        "volume": {
          "maximum": 1,
          "minimum": 0,
          "optional": true,
          "type": "number"
        }
      },
      "type": "object"
    },
    "tts.TtsVoice": {
      "properties": {
        "eventTypes": {
          "items": {
            "$ref": "tts.EventType"
          },
          "optional": true,
          "type": "array"
        },
        "extensionId": {
          "optional": true,
          "type": "string"
        },
        "gender": {
          "$ref": "tts.VoiceGender",
          "optional": true
        },
        "lang": {
          "optional": true,
          "type": "string"
        },
        "remote": {
          "optional": true,
          "type": "boolean"
        },
        "voiceName": {
          "optional": true,
          "type": "string"
        }
      },
      "type": "object"
    },
    "tts.VoiceGender": {
      "enum": [
        "male",
        "female"
      ],
      "type": "string"
    },
    "ttsEngine.AudioBuffer": {
      "properties": {
        "audioBuffer": {
          "type": "binary"
        },
        "charIndex": {
          "optional": true,
          "type": "integer"
        },
        "isLastBuffer": {
          "optional": true,
          "type": "boolean"
        }
      },
      "type": "object"
    },
    "ttsEngine.LanguageInstallStatus": {
      "enum": [
        "notInstalled",
        "installing",
        "installed",
        "failed"
      ],
      "type": "string"
    },
    "ttsEngine.LanguageStatus": {
      "properties": {
        "error": {
          "optional": true,
          "type": "string"
        },
        "installStatus": {
          "$ref": "ttsEngine.LanguageInstallStatus"
        },
        "lang": {
          "type": "string"
        }
      },
      "type": "object"
    },
    "windows.CreateType": {
      "enum": [
        "normal",
        "popup",
        "panel"
      ],
      "type": "string"
    },
    "windows.QueryOptions": {
      "properties": {
        "populate": {
          "optional": true,
          "type": "boolean"
        },
        "windowTypes": {
          "items": {
            "$ref": "windows.WindowType"
          },
          "optional": true,
          "type": "array"
        }
      },
      "type": "object"
    },
    "windows.WindowState": {
      "enum": [
        "normal",
        "minimized",
        "maximized",
        "fullscreen",
        "locked-fullscreen"
      ],
      "type": "string"
    },
    "windows.WindowType": {
      "enum": [
        "normal",
        "popup",
        "panel",
        "app",
        "devtools",
        "custom-tab"
      ],
      "type": "string"
    }
  }
};
