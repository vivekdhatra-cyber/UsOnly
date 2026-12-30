export { initializeApp } from "firebase/app";
export { getAuth, initializeAuth, indexedDBLocalPersistence, browserLocalPersistence, createUserWithEmailAndPassword, signInWithEmailAndPassword, onAuthStateChanged, signOut } from "firebase/auth";
export { getFirestore, collection, addDoc, query, where, updateDoc, runTransaction, getDoc, deleteDoc, onSnapshot, serverTimestamp, doc, setDoc } from "firebase/firestore";
export { Peer } from "peerjs";
