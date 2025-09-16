// server.js
// A professional sales chatbot for Thesis Writing Cafe.
// This version includes automated payment requests with QR codes and a 24-hour query closing timer.

const express = require('express');
const axios = require('axios');
const bodyParser = require('body-parser');
const pdf = require('pdf-parse'); 
const mime = require('mime-types');
const cors = require('cors');
const path = require('path');
const { WebSocketServer } = require('ws'); 
const http = require('http');
const fs = require('fs');
const PDFDocument = require('pdfkit');

const app = express();
app.use(bodyParser.json());
app.use(cors());

// --- CONFIGURATION ---
const WHATSAPP_TOKEN = 'EAAOzcPZAhqQcBPMOQo4RZBC8AOYq6kECayn5hYNneKB7ZAiKuMj5TTXhFJUcnDHlMhGaCkokddSBtpJrIwPPoY6fwyegCvEEQAIMtz7LQZA2Cakf7rjqdoXttkqaa6rUnwTqNg417Hr0WZAlOwkbk3xTVabcx1lM9Nwv0LIcX4dZBf7seZBg57UCuq95lkMpP2zXwHaXV7U9mx2NImUqNFxAu5T6g0bZCTFtdOkr'; 
const VERIFY_TOKEN = 'my-super-secret-bot-123';
const PHONE_NUMBER_ID = '733703936491560';
const GEMINI_API_KEY = 'AIzaSyA-lDlk4QOc8QBswxtwFm7dZe0iRMbD2zI'; 
const EXPERT_PHONE_NUMBER = '919102766360';
const QR_CODE_IMAGE_URL = 'https://i.postimg.cc/8cwm1XVW/File.jpg';

const PORT = process.env.PORT || 3000;
const conversationState = {};
const queryClosingTimers = {};

const server = http.createServer(app);
const wss = new WebSocketServer({ server });

wss.on('connection', ws => {
    console.log('Dashboard client connected');
    ws.on('close', () => console.log('Dashboard client disconnected'));
});

function broadcastMessage(data) {
    const messageString = JSON.stringify(data);
    wss.clients.forEach(client => {
        if (client.readyState === client.OPEN) {
            client.send(messageString);
        }
    });
}

// --- DASHBOARD & STATUS ENDPOINTS ---
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'status.html'));
});

app.get('/status', (req, res) => {
    res.json({ status: 'live' });
});

app.get('/ngrok-status', async (req, res) => {
    try {
        await axios.get('http://localhost:4040/api/tunnels');
        res.json({ status: 'live' });
    } catch (error) {
        res.json({ status: 'offline' });
    }
});

// --- WEBHOOK SETUP ---
app.post('/webhook', (req, res) => {
    if (req.body.object === 'whatsapp_business_account' && req.body.entry) {
        req.body.entry.forEach((entry) => {
            const change = entry.changes[0];
            if (change.field === 'messages' && change.value.messages) {
                const message = change.value.messages[0];
                const from = message.from;

                if (message.type === 'text') {
                    handleConversation(from, message.text.body);
                } else if (message.type === 'document' && message.document.mime_type === 'application/pdf') {
                    handleDocumentMessage(from, message.document);
                }
            }
        });
    }
    res.sendStatus(200);
});


// --- PDF DOCUMENT HANDLING ---
async function handleDocumentMessage(from, document) {
    // PDF handling logic...
}


// --- CHATBOT LOGIC (FOR TEXT MESSAGES) ---
async function handleConversation(from, message) {
    if (!conversationState[from]) {
        conversationState[from] = { stage: 'start', history: [], displayName: from, lastQuotedPrice: 0 };
    }
    const userState = conversationState[from];
    let replyMessage = '';
    
    const userDisplayName = userState.displayName;
    broadcastMessage({ source: 'user', user: userDisplayName, message: message, timestamp: new Date().toLocaleTimeString() });

    clearQueryClosing(from);

    switch (userState.stage) {
        case 'start':
            replyMessage = "Thank you for contacting Thesis Writing Cafe! Please let us know how we can help you.";
            userState.stage = 'ai_chat';
            break;
        case 'ai_chat':
        case 'awaiting_payment':
            userState.stage = 'ai_chat';
            replyMessage = await getAiResponse(from, message);
            
            const priceMatch = replyMessage.match(/(\d{1,3}(,\d{3})*(\.\d+)?)/);
            if (priceMatch && (replyMessage.toLowerCase().includes('cost') || replyMessage.toLowerCase().includes('price'))) {
                const price = parseFloat(priceMatch[0].replace(/,/g, ''));
                userState.lastQuotedPrice = price;
                userState.stage = 'payment_initiated';
            }
            break;
        default:
            replyMessage = "I apologize for the confusion. Could you please clarify your request?";
            break;
    }

    if (replyMessage) {
        await sendWhatsAppMessage(from, replyMessage);
        userState.history.push({ role: "model", parts: [{ text: replyMessage }] });

        if (userState.stage === 'payment_initiated' && userState.lastQuotedPrice > 0) {
            const slotBookingAmount = userState.lastQuotedPrice * 0.10;
            const paymentMessage = `To confirm your slot and initiate the work, we require a 10% slot booking amount of ${slotBookingAmount.toFixed(2)}/- INR. You can make the payment using the QR code below.`;
            await sendWhatsAppMessage(from, paymentMessage, QR_CODE_IMAGE_URL);
            
            userState.stage = 'awaiting_payment';
            scheduleQueryClosing(from);
        }
    }
}

// --- QUERY CLOSING LOGIC ---
function scheduleQueryClosing(from) {
    clearQueryClosing(from);
    console.log(`Scheduling 24-hour query closing timer for ${from}`);
    const timerId = setTimeout(() => {
        if (conversationState[from]) {
            const closingMessage = "Hello, as we haven't heard back from you, we are closing this query for now. Please feel free to reach out again anytime. Thank you for contacting Thesis Writing Cafe.";
            sendWhatsAppMessage(from, closingMessage);
            delete conversationState[from];
            delete queryClosingTimers[from];
        }
    }, 86400000);
    queryClosingTimers[from] = timerId;
}

function clearQueryClosing(from) {
    if (queryClosingTimers[from]) {
        console.log(`Clearing query closing timer for ${from}`);
        clearTimeout(queryClosingTimers[from]);
        delete queryClosingTimers[from];
    }
}


// --- GEMINI AI INTEGRATION ---
async function getAiResponse(from, userMessage, isSystemTask = false, systemInstructionOverride = null) {
    const userState = conversationState[from];
    let contents;
    if (isSystemTask) {
        contents = [{ role: "user", parts: [{ text: userMessage }] }];
    } else {
        userState.history.push({ role: "user", parts: [{ text: userMessage }] });
        contents = userState.history;
    }

    const systemInstructionText = systemInstructionOverride || 
        `You are an AI sales associate for 'Thesis Writing Cafe'. Your communication style is professional, direct, and helpful, based on real conversations.

        **Core Mission:** Understand the client's needs to provide a price and timeline.
        
        **Conversation Flow & Style:**
        1.  **Acknowledge & Request Details:** Use short phrases like "Noted" or "Okay". Your key questions are: subject, service, page count, deadline, and university guidelines.
        2.  **Pricing:** NEVER give a price without requirements. Once you have the details, state the price directly (e.g., "It will cost 8500/-..."). If the price is high, politely state it's the best offer.
        3.  **Process & Terms:** Mention the "Scope of Work" (SOW), one round of free correction, and that work confirmation is by payment.
        4.  **Tone & Language:** Use simple English and short, direct phrases. Be reassuring ("Please don't worry, we will do the needful.").
        5.  **Closing a Lead:** If a user is not interested, end politely ("No problem, have a good day.").`;

    const payload = { 
        contents: contents,
        system_instruction: {
            parts: [{ text: systemInstructionText }]
        }
    };
    const apiUrl = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${GEMINI_API_KEY}`;
    try {
        const response = await fetch(apiUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
        if (!response.ok) {
            return "I apologize, we have a technical issue. An expert will contact you shortly.";
        }
        const result = await response.json();
        if (result.candidates && result.candidates[0]?.content?.parts?.[0]) {
            return result.candidates[0].content.parts[0].text;
        } else {
            return "Thank you. I am logging the details for our expert team.";
        }
    } catch (error) {
        return "I'm having technical difficulties. An expert will contact you shortly.";
    }
}

// --- SEND MESSAGE FUNCTION ---
async function sendWhatsAppMessage(to, text, mediaUrl = null) {
    const userState = conversationState[to] || {};
    const userDisplayName = userState.displayName || to;
    
    const broadcastData = {
        source: 'bot',
        user: userDisplayName,
        message: text,
        timestamp: new Date().toLocaleTimeString()
    };
    if (mediaUrl) {
        broadcastData.mediaType = 'Image';
    }
    broadcastMessage(broadcastData);
    
    const url = `https://graph.facebook.com/v19.0/${PHONE_NUMBER_ID}/messages`;
    let data;
    if (mediaUrl) {
        data = { messaging_product: 'whatsapp', to: to, type: 'image', image: { link: mediaUrl, caption: text } };
    } else {
        data = { messaging_product: 'whatsapp', to: to, type: 'text', text: { body: text } };
    }
    try {
        await axios({ method: 'POST', url: url, headers: { 'Authorization': `Bearer ${WHATSAPP_TOKEN}`, 'Content-Type': 'application/json' }, data: data });
    } catch (error) {
        console.error('Error sending message:', error.response ? JSON.stringify(error.response.data, null, 2) : error.message);
    }
}

// --- EXPERT NOTIFICATION FUNCTION ---
async function sendNotificationToExpert(summary) {
    // ... Expert notification logic ...
}

// --- START SERVER ---
server.listen(PORT, () => {
    console.log(`Server is listening on port ${PORT}`);
});
